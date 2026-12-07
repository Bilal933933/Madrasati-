import { Injectable, OnModuleDestroy, OnModuleInit } from '@nestjs/common';
import { ConfigService } from '@nestjs/config';
import { AppError } from '../../shared/common/errors/app-error.js';
import { ErrorCode } from '../../shared/common/errors/error-codes.js';
import { LoggerService } from '../../shared/common/logger/logger.service.js';
import { RagService } from '../../shared/knowledge/rag.service.js';
import { ContextService } from '../../shared/student-context/context.service.js';
import { DshSession, type DshSessionConfig } from './dsh-session.js';
import {
  RuntimeCounters,
  type AgentRuntimeMetrics,
  type MetricsSnapshotInput,
} from './runtime-metrics.js';
import { ModelRotation } from './model-fallback.js';
import {
  DEFAULT_DRAIN_TIMEOUT_MS,
  DEFAULT_IDLE_MS,
  DEFAULT_MAX_SESSIONS,
  DEFAULT_QUEUE_LIMIT,
  loadRuntimeSettings,
  readIntOr,
} from './runtime-settings.js';
import { sessionIdForThread } from './session-id.js';
import { SessionPool } from './session-pool.js';
import {
  TurnExecutor,
  type RuntimePromptInput,
  type RuntimePromptResult,
  type TurnPayload,
  type RuntimeTurn,
} from './turn-executor.js';
import { TurnScheduler } from './turn-scheduler.js';

export type {
  RuntimePromptInput,
  RuntimePromptResult,
} from './turn-executor.js';
export type { AgentRuntimeMetrics } from './runtime-metrics.js';

/**
 * الواجهة العامة لمشغّل DSH: تعتمد الطلبات، تسلّمها للطابور، وتنفّذ الدور
 * على جلسة محادثته. تفاصيل السعة في `SessionPool`، وتنفيذ الدور في
 * `TurnExecutor`، والترتيب في `TurnScheduler`.
 *
 * الحدود المقصودة:
 * - لا تُحفظ رسائل هنا؛ الحفظ مسؤولية `AgentChatService`.
 * - الهوية تُشتق من `threadId` على الخادم فقط، ولا تأتي من الجسم.
 * - جلسة DSH واحدة لكل محادثة، ودور واحد في وقت واحد لكل جلسة.
 */

const SWEEP_INTERVAL_MS = 60_000;

@Injectable()
export class AgentRuntimeService implements OnModuleInit, OnModuleDestroy {
  private readonly counters = new RuntimeCounters();
  private readonly rotation = new ModelRotation();
  private readonly pool: SessionPool;
  private readonly executor: TurnExecutor;
  private readonly scheduler: TurnScheduler<TurnPayload, RuntimePromptResult>;
  private draining = false;
  private sweeper: NodeJS.Timeout | undefined;
  private readonly startedAt = Date.now();

  constructor(
    private readonly config: ConfigService,
    private readonly contextService: ContextService,
    private readonly rag: RagService,
    private readonly logger: LoggerService,
  ) {
    this.pool = new SessionPool((runtimeConfig) =>
      this.createSession(runtimeConfig),
    );
    this.executor = new TurnExecutor({
      pool: this.pool,
      counters: this.counters,
      rotation: this.rotation,
      contextService: this.contextService,
      rag: this.rag,
      logger: this.logger,
      release: (turn) => this.scheduler.release(turn),
    });
    this.scheduler = new TurnScheduler({
      needsSlot: (turn) => !this.pool.has(turn.sessionId),
      canStart: (turn, reserved) => this.executor.canStart(turn, reserved),
      run: (turn) => {
        void this.runTurn(turn);
      },
      onTimeout: (turn) => {
        this.counters.timedOut += 1;
        this.counters.rejected += 1;
        return new AppError({
          code: ErrorCode.RATE_LIMIT,
          status: 503,
          userMessage: 'الطلب في الانتظار أطول من المسموح. حاول بعد قليل.',
          details: { queueTimeoutMs: turn.payload.settings.queueTimeoutMs },
        });
      },
    });
  }

  get enabled(): boolean {
    return this.config.get<string>('AGENT_RUNTIME_ENABLED') === 'true';
  }

  onModuleInit(): void {
    if (!this.enabled) return;
    loadRuntimeSettings(this.config);

    this.sweeper = setInterval(() => {
      void this.sweepIdle();
    }, SWEEP_INTERVAL_MS);
    this.sweeper.unref();
  }

  async onModuleDestroy(): Promise<void> {
    await this.drain();
  }

  /**
   * يعتمد الطلب ويعيد النتيجة عند انتهاء دوره. الرفض الفوري يقتصر على
   * الخدمة المعطّلة/المغلقة أو امتلاء طابور الطالب/العام.
   */
  async prompt(input: RuntimePromptInput): Promise<RuntimePromptResult> {
    if (!this.enabled) {
      throw new AppError({
        code: ErrorCode.INTERNAL,
        status: 503,
        userMessage: 'المساعد الذكي غير مفعّل على هذا الخادم.',
        details: { missing: 'AGENT_RUNTIME_ENABLED' },
      });
    }

    const settings = loadRuntimeSettings(this.config);

    if (this.draining) {
      throw new AppError({
        code: ErrorCode.INTERNAL,
        status: 503,
        userMessage: 'الخدمة تُغلق الآن. أعد المحاولة بعد قليل.',
        details: { draining: true },
      });
    }

    const sessionId = sessionIdForThread(input.threadId);
    const userId = input.userId;

    if (this.scheduler.waitingCount >= settings.queueLimit) {
      this.counters.rejected += 1;
      throw new AppError({
        code: ErrorCode.INTERNAL,
        status: 503,
        userMessage: 'المساعد مزدحم الآن. حاول بعد قليل.',
        details: {
          waiting: this.scheduler.waitingCount,
          queueLimit: settings.queueLimit,
        },
      });
    }

    if (
      userId !== undefined &&
      this.scheduler.pendingForUser(userId) >= settings.maxPendingPerUser
    ) {
      this.counters.rejected += 1;
      throw new AppError({
        code: ErrorCode.RATE_LIMIT,
        status: 429,
        userMessage: 'لديك طلبات كثيرة في الانتظار. انتظر انتهاء أحدها.',
        details: { userId, maxPendingPerUser: settings.maxPendingPerUser },
      });
    }

    this.counters.prompts += 1;
    return new Promise<RuntimePromptResult>((resolve, reject) => {
      const turn: RuntimeTurn = {
        sessionId,
        userId,
        payload: { input, settings },
        enqueuedAt: 0,
        timer: undefined,
        reserved: false,
        resolve,
        reject,
      };
      this.scheduler.enqueue(turn, settings);
      this.logger.debug(
        { event: 'agent_turn_queued', threadId: input.threadId, userId },
        'Agent turn queued',
        {
          waiting: this.scheduler.waitingCount,
          active: this.scheduler.activeCount,
        },
      );
    });
  }

  /** لقطة مقاييس بلا بيانات شخصية — تُستخدم للمراقبة وحدود السعة. */
  metrics(): AgentRuntimeMetrics {
    const snapshot: MetricsSnapshotInput = {
      enabled: this.enabled,
      draining: this.draining,
      liveSessions: this.pool.size,
      busySessions: this.pool.busyCount(),
      maxSessions: readIntOr(
        this.config,
        'AGENT_RUNTIME_MAX_SESSIONS',
        DEFAULT_MAX_SESSIONS,
      ),
      activeTurns: this.scheduler.activeCount,
      waitingTurns: this.scheduler.waitingCount,
      queueLimit: readIntOr(
        this.config,
        'AGENT_RUNTIME_QUEUE_LIMIT',
        DEFAULT_QUEUE_LIMIT,
      ),
      oldestWaitMs: this.scheduler.oldestWaitMs,
      uptimeMs: Date.now() - this.startedAt,
    };
    return this.counters.snapshot(snapshot);
  }

  /**
   * إغلاق لطيف: يرفض الجديد، يُفرغ المنتظرين، يمنح الجاري مهلة حتى ينتهي،
   * ثم يوقف كل عمليات DSH. تُستدعى من `onModuleDestroy` عند SIGTERM/SIGINT.
   */
  async drain(): Promise<void> {
    if (this.draining) return;
    this.draining = true;

    if (this.sweeper !== undefined) {
      clearInterval(this.sweeper);
      this.sweeper = undefined;
    }

    const closed = new AppError({
      code: ErrorCode.INTERNAL,
      status: 503,
      userMessage: 'الخدمة تُغلق الآن. أعد المحاولة بعد قليل.',
      details: { draining: true },
    });
    this.counters.rejected += this.scheduler.drain(closed);
    await this.scheduler.waitForIdle(this.drainTimeoutMs());
    await this.pool.stopAll();
  }

  /** إيقاف العملية قبل حذف الملفات، حتى لا يبقى قفل جلسة حيّ. */
  async stop(threadId: number): Promise<void> {
    const sessionId = sessionIdForThread(threadId);
    const notFound = new AppError({
      code: ErrorCode.NOT_FOUND,
      status: 404,
      userMessage: 'لا يوجد محادثة بهذا المعرف.',
      details: { sessionId },
    });
    this.counters.rejected += this.scheduler.cancelForSession(
      sessionId,
      notFound,
    );
    await this.pool.close(sessionId);
  }

  /** نقطة استبدال للاختبار: العملية الحقيقية افتراضيًا. */
  protected createSession(config: DshSessionConfig): DshSession {
    return new DshSession(config);
  }

  private async runTurn(turn: RuntimeTurn): Promise<void> {
    try {
      await this.executor.run(turn);
    } finally {
      this.scheduler.finish(turn);
    }
  }

  private async sweepIdle(): Promise<void> {
    const idleMs = readIntOr(
      this.config,
      'AGENT_RUNTIME_IDLE_MS',
      DEFAULT_IDLE_MS,
    );
    await this.pool.sweepIdle(
      idleMs,
      (sessionId) => this.scheduler.isRunning(sessionId),
      (sessionId) => {
        this.logger.debug(
          { event: 'agent_session_idle_closed' },
          'Closing idle DSH session',
          { sessionId },
        );
      },
    );
  }

  private drainTimeoutMs(): number {
    try {
      return loadRuntimeSettings(this.config).drainTimeoutMs;
    } catch {
      return DEFAULT_DRAIN_TIMEOUT_MS;
    }
  }
}
