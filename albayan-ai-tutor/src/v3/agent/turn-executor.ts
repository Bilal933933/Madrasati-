import { AppError } from '../../shared/common/errors/app-error.js';
import { ErrorCode } from '../../shared/common/errors/error-codes.js';
import type { LoggerService } from '../../shared/common/logger/logger.service.js';
import type { RagService } from '../../shared/knowledge/rag.service.js';
import type { ContextService } from '../../shared/student-context/context.service.js';
import type {
  DshPromptOptions,
  DshPromptResult,
  DshSessionEvent,
  DshUserQuestionRequest,
  DshUserQuestionResult,
} from './dsh-session.js';
import { buildSessionPrompt } from './prompt/session-context.js';
import {
  cooldownFor,
  rotationTriggerOf,
  ModelRotation,
} from './model-fallback.js';
import type { RuntimeCounters } from './runtime-metrics.js';
import type { ProviderRoute, RuntimeSettings } from './runtime-settings.js';
import type { Entry, SessionPool } from './session-pool.js';
import type { CapacityView, ScheduledTurn } from './turn-scheduler.js';

export interface RuntimePromptResult {
  reply: string;
  sessionId: string;
  resumed: boolean;
}

export interface RuntimePromptInput {
  threadId: number;
  userId?: number;
  text: string;
  onStatus?: (status: 'searching_knowledge' | 'generating') => void;
  /** يُستدعى لكل حدث جلسة أثناء الدور — قبل انتهاء `session/wait`. */
  onEvent?: (event: DshSessionEvent) => void;
  /** يُستدعى حين يسأل النموذج الطالب، وينتظر جوابه أو إلغاءه. */
  onUserQuestion?: (
    request: DshUserQuestionRequest,
  ) => Promise<DshUserQuestionResult>;
}

export interface TurnPayload {
  input: RuntimePromptInput;
  settings: RuntimeSettings;
}

export type RuntimeTurn = ScheduledTurn<TurnPayload, RuntimePromptResult>;

export interface TurnExecutorDeps {
  pool: SessionPool;
  counters: RuntimeCounters;
  /** حالة موديلات المزوّد المشتركة بين كل الجلسات. */
  rotation: ModelRotation;
  contextService: ContextService;
  rag: RagService;
  logger: LoggerService;
  /** تحرير الحجز بعد معرفة أن الجلسة موجودة أو أُنشئت. */
  release: (turn: RuntimeTurn) => void;
}

/**
 * ينفّذ دورًا واحدًا على جلسة محادثته: يضمن الجلسة، يبني نص الدور، يستدعي
 * DSH، ويسلّم النتيجة أو الخطأ. لا يعرف الترتيب ولا الإغلاق — يتركهما للخدمة.
 */
export class TurnExecutor {
  constructor(private readonly deps: TurnExecutorDeps) {}

  /** هل تسمح السعة الحالية ببدء هذا الدور؟ */
  canStart(turn: RuntimeTurn, reserved: CapacityView): boolean {
    const { pool } = this.deps;
    if (pool.has(turn.sessionId)) return true;

    const settings = turn.payload.settings;
    const sessions = [...pool.localSessions().values()];

    if (turn.userId !== undefined) {
      const mine = sessions.filter((entry) => entry.userId === turn.userId);
      if (
        mine.length + reserved.reservedForUser >= settings.maxSessionsPerUser &&
        !mine.some((entry) => !entry.busy)
      ) {
        return false;
      }
    }

    return (
      pool.size + reserved.reservedTotal < settings.maxSessions ||
      sessions.some((entry) => !entry.busy)
    );
  }

  async run(turn: RuntimeTurn): Promise<void> {
    const { sessionId, payload } = turn;
    const { input, settings } = payload;
    const { counters, logger } = this.deps;
    let entry: Entry | undefined;
    const startedAt = Date.now();
    counters.recordQueueWait(startedAt - turn.enqueuedAt);

    try {
      entry = await this.ensureEntry(turn);
      entry.busy = true;
      entry.lastUsed = Date.now();

      const promptText = await buildSessionPrompt(input, entry, {
        contextService: this.deps.contextService,
        rag: this.deps.rag,
      });
      const result = await this.promptWithFallback(
        entry,
        sessionId,
        promptText,
        {
          timeoutMs: settings.promptTimeoutMs,
          onEvent: input.onEvent,
          onUserQuestion: input.onUserQuestion,
        },
        settings,
      );

      if (input.userId !== undefined && entry.studentProfile !== null) {
        entry.studentContextSent = true;
      }
      counters.completed += 1;
      counters.recordPrompt(Date.now() - startedAt);

      logger.debug(
        { event: 'agent_session_answered', threadId: input.threadId },
        'DSH session answered',
        {
          sessionId,
          replyLength: result.reply.length,
          resumed: result.resumed,
        },
      );
      turn.resolve({ reply: result.reply, sessionId, resumed: result.resumed });
    } catch (error) {
      if (error instanceof AppError) {
        counters.rejected += 1;
        turn.reject(error);
      } else {
        counters.failed += 1;
        logger.error(
          { event: 'agent_session_failed', threadId: input.threadId },
          'DSH session failed',
          error,
          { sessionId },
        );
        turn.reject(
          new AppError({
            code: ErrorCode.AI_UPSTREAM,
            status: 502,
            userMessage: 'تعذّر على المساعد إكمال الرد. حاول مرة أخرى.',
            details: {
              sessionId,
              message: error instanceof Error ? error.message : String(error),
            },
          }),
        );
      }
    } finally {
      if (entry !== undefined) {
        entry.busy = false;
        entry.lastUsed = Date.now();
      }
    }
  }

  /**
   * ينفّذ الدور، وينتقل إلى المسار التالي (مفتاح آخر للموديل نفسه، ثم موديل
   * آخر) إن استُنفدت حصته أو تعذّر تشغيله، ثم يعيد المحاولة على الجلسة نفسها
   * بعد استئنافها. قبل الإرسال يتحقق من تبريد مسار الجلسة (استنفده دور آخر)
   * فيبدّل مسبقًا بدل انتظار 429. يُعاد الخطأ كما هو إن لم يبقَ مسار متاح.
   */
  private async promptWithFallback(
    entry: Entry,
    sessionId: string,
    text: string,
    options: DshPromptOptions,
    settings: RuntimeSettings,
  ): Promise<DshPromptResult> {
    const { pool, rotation, counters, logger } = this.deps;
    const routeIds = settings.routes.map((route) => route.id);
    const routeById = new Map(
      settings.routes.map((route) => [route.id, route]),
    );

    if (rotation.isCooling(entry.route.id)) {
      const available = routeById.get(rotation.pick(routeIds));
      if (available !== undefined && available.id !== entry.route.id) {
        const from = entry.route;
        await entry.session.stop();
        pool.rotate(entry, settings, sessionId, available);
        counters.modelFallbacks += 1;
        logger.info(
          { event: 'agent_route_preflight_switch' },
          'DSH session switched route before the turn',
          { sessionId, reason: 'cooldown', ...switchDetails(from, available) },
        );
      }
    }

    for (;;) {
      try {
        const result = await entry.session.prompt(text, options);
        rotation.clear(entry.route.id);
        return result;
      } catch (error) {
        const trigger = rotationTriggerOf(error);
        if (trigger === undefined) throw error;

        const from = entry.route;
        const cooldown = cooldownFor(trigger, error);
        for (const route of settings.routes) {
          const affected =
            trigger === 'unavailable'
              ? // موديل مسحوب/غير معروف يسقط بكل مفاتيحه.
                route.model === from.model
              : route.id === from.id;
          if (affected) rotation.markExhausted(route.id, cooldown);
        }

        const to = routeById.get(rotation.next(routeIds, from.id) ?? '');
        if (to === undefined) throw error;

        await entry.session.stop();
        pool.rotate(entry, settings, sessionId, to);
        counters.modelFallbacks += 1;
        logger.warn(
          { event: 'agent_route_fallback' },
          'DSH session switched route after provider failure',
          { sessionId, trigger, ...switchDetails(from, to) },
        );
      }
    }
  }

  /** يعيد جلسة المحادثة، وينشئها إن لزم مع احترام سقفي الطالب والعام. */
  private async ensureEntry(turn: RuntimeTurn): Promise<Entry> {
    const { pool, counters } = this.deps;
    const { sessionId, payload } = turn;
    const existing = pool.get(sessionId);
    if (existing !== undefined) {
      this.deps.release(turn);
      return existing;
    }

    const evicted = await pool.makeRoom(payload.settings, turn.userId);
    counters.sessionsEvicted += evicted;

    const entry = pool.create(
      payload.settings,
      sessionId,
      turn.userId,
      this.pickRoute(payload.settings),
    );
    counters.sessionsCreated += 1;
    this.deps.release(turn);
    return entry;
  }

  /** أول مسار خارج مهلة التبريد، وإلا الأول حتى لا نرفض الطلب محليًا. */
  private pickRoute(settings: RuntimeSettings): ProviderRoute {
    const id = this.deps.rotation.pick(
      settings.routes.map((route) => route.id),
    );
    return (
      settings.routes.find((route) => route.id === id) ?? settings.routes[0]
    );
  }
}

/** تفاصيل تبديل آمنة للسجل: لا مفتاح ولا جزء منه، فقط موقعه واسم الموديل. */
function switchDetails(
  from: ProviderRoute,
  to: ProviderRoute,
): Record<string, string | number> {
  return {
    fromModel: from.model,
    toModel: to.model,
    fromKey: from.keyIndex,
    toKey: to.keyIndex,
  };
}
