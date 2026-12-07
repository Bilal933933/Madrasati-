import { ChildProcess, spawn } from 'node:child_process';
import { mkdirSync } from 'node:fs';
import { join } from 'node:path';
import { JsonRpcError, JsonRpcLineTransport } from './json-rpc-lines.js';

/**
 * عملية DSH واحدة لجلسة واحدة.
 *
 * العقد مع DSH:
 * - `initialize` مرة واحدة بعد الإقلاع.
 * - `session/resume` للجلسة المحفوظة، وإن لم توجد يُنشئها `session/prompt`.
 * - `session/wait` حتى نهاية الشجرة (بما فيها الوكلاء الفرعيون).
 * - النص النهائي من إشعار `session.event` من نوع `assistant/message`.
 *
 * الجلسة لا تُشغَّل مع كل سؤال، بل تبقى حيّة حتى إغلاق خامل أو حذف.
 */

export interface DshSessionConfig {
  sessionId: string;
  nodePath: string;
  binPath: string;
  profile: string;
  dshHome: string;
  agentsHome: string;
  workDir: string;
  provider: string;
  model: string;
  /**
   * وضع الصلاحيات المطلوب تطبيعه على الجلسة عند الاستئناف (`student` افتراضيًا).
   * الجلسة الجديدة تأخذ افتراضيات البروفايل، وهذا يمنع بقاء مفتاح أوسع في محادثة قديمة.
   */
  permissionMode?: string;
  baseUrl?: string;
  apiKey?: string;
  googleApiKey?: string;
  spawnTimeoutMs?: number;
  promptTimeoutMs?: number;
  shutdownGraceMs?: number;
}

export interface DshPromptResult {
  reply: string;
  resumed: boolean;
}

/** حدث سجل جلسة كما يصل من DSH — الحقول المستخدمة فقط. */
export interface DshSessionEvent {
  type?: string;
  seq?: number;
  time?: number;
  data?: {
    turn?: number;
    step?: number;
    /** نص في أحداث أخرى، وكائن في `turn/end`. */
    reason?:
      | string
      | {
          kind?: string;
          error?: { message?: string };
        };
    message?: {
      role?: string;
      content?: Array<{ type?: string; text?: string }>;
    };
  };
}

export interface DshPromptOptions {
  onEvent?: (event: DshSessionEvent) => void;
  /** يُنادى حين يسأل النموذج الطالب عبر `ask_user_question`. */
  onUserQuestion?: (
    request: DshUserQuestionRequest,
  ) => Promise<DshUserQuestionResult>;
  timeoutMs?: number;
}

export interface DshUserQuestionOption {
  label: string;
  description?: string;
}

/** سؤال واحد كما يطلبه النموذج — نفس عقد `dsh-user-questions`. */
export interface DshUserQuestion {
  id: string;
  question: string;
  detail?: string;
  header?: string;
  options?: DshUserQuestionOption[];
  multiSelect?: boolean;
}

export interface DshUserQuestionRequest {
  requestId: string;
  sessionId: string;
  questions: DshUserQuestion[];
}

export interface DshUserQuestionAnswer {
  id: string;
  selected: string[];
  custom?: string;
}

/** جواب الطالب أو إلغاؤه؛ الإلغاء لا يعني موافقة. */
export type DshUserQuestionResult =
  { answers: DshUserQuestionAnswer[] } | { cancelled: true };

/** نص رسالة المساعد في الحدث، أو سلسلة فارغة لأي حدث آخر. */
export function assistantTextOf(event: DshSessionEvent): string {
  if (event.type !== 'assistant/message') return '';
  const blocks = event.data?.message?.content ?? [];
  return blocks
    .filter((block) => block?.type === 'text' && typeof block.text === 'string')
    .map((block) => block.text)
    .join('');
}

/**
 * خطأ الدور من حدث `turn/end`، أو `undefined` إن اكتمل الدور.
 *
 * DSH يُنهي الدور بخطأ دون أن يرفض `session/wait`، فبدون هذا الفحص يُحفظ
 * رد فارغ ويُرسل `response-complete` كأن كل شيء نجح.
 */
export function turnFailureOf(events: DshSessionEvent[]): Error | undefined {
  for (let index = events.length - 1; index >= 0; index -= 1) {
    const event = events[index];
    if (event?.type !== 'turn/end') continue;

    const reason = event.data?.reason;
    if (reason === undefined || typeof reason === 'string') return undefined;
    if (reason.kind === 'completed') return undefined;

    const message =
      reason.error?.message ??
      `turn ended without completion (${String(reason.kind ?? 'unknown')})`;
    return new Error(message);
  }
  return undefined;
}

const DEFAULT_SPAWN_TIMEOUT_MS = 30_000;
const DEFAULT_PROMPT_TIMEOUT_MS = 120_000;
const DEFAULT_SHUTDOWN_GRACE_MS = 5_000;

interface SessionEventParams {
  sessionId?: string;
  event?: DshSessionEvent;
}

export class DshSession {
  private child: ChildProcess | undefined;
  private transport: JsonRpcLineTransport | undefined;
  private starting: Promise<void> | undefined;
  private started = false;
  private resumeChecked = false;
  private resumed = false;
  private exitReason: Error | undefined;
  private events: DshSessionEvent[] = [];
  private listener: ((event: DshSessionEvent) => void) | undefined;
  private questionHandler:
    | ((request: DshUserQuestionRequest) => Promise<DshUserQuestionResult>)
    | undefined;

  constructor(private readonly config: DshSessionConfig) {}

  async prompt(
    text: string,
    options: DshPromptOptions = {},
  ): Promise<DshPromptResult> {
    const timeoutMs =
      options.timeoutMs ??
      this.config.promptTimeoutMs ??
      DEFAULT_PROMPT_TIMEOUT_MS;
    await this.ensureStarted();
    const transport = this.requireTransport();

    if (!this.resumeChecked) {
      this.resumed = await this.tryResume();
      this.resumeChecked = true;
    }

    this.events = [];
    this.listener = options.onEvent;
    this.questionHandler = options.onUserQuestion;
    try {
      await transport.request(
        'session/prompt',
        {
          sessionId: this.config.sessionId,
          contentBlocks: [{ type: 'text', text }],
          timeZone: 'UTC',
        },
        30_000,
      );
      await transport.request(
        'session/wait',
        { sessionId: this.config.sessionId },
        timeoutMs,
      );
    } catch (error) {
      if (error instanceof JsonRpcError && /timed out/i.test(error.message)) {
        await this.stop();
      }
      throw error;
    } finally {
      this.listener = undefined;
      this.questionHandler = undefined;
    }

    const failure = turnFailureOf(this.events);
    if (failure !== undefined) throw failure;

    const reply = this.lastAssistantText();
    if (reply === '') throw new Error('DSH returned an empty assistant reply');

    return { reply, resumed: this.resumed };
  }

  async stop(): Promise<void> {
    const child = this.child;
    if (child === undefined) return;

    try {
      await this.transport?.request('shutdown', undefined, 3_000);
    } catch {
      // إغلاق غير لطيف مقبول: ما يهم أن العملية تنتهي ويُحرَّر القفل.
    }

    const grace = this.config.shutdownGraceMs ?? DEFAULT_SHUTDOWN_GRACE_MS;
    if (!(await this.waitForExit(child, grace))) {
      child.kill('SIGTERM');
      if (!(await this.waitForExit(child, 2_000))) {
        child.kill('SIGKILL');
        await this.waitForExit(child, 2_000);
      }
    }

    this.transport?.close('DSH session stopped');
    this.transport = undefined;
    this.child = undefined;
    this.started = false;
    this.starting = undefined;
    this.resumeChecked = false;
    this.resumed = false;
  }

  private ensureStarted(): Promise<void> {
    if (this.started) return Promise.resolve();
    if (this.starting !== undefined) return this.starting;
    this.starting = this.start().finally(() => {
      this.starting = undefined;
    });
    return this.starting;
  }

  private async start(): Promise<void> {
    mkdirSync(this.config.workDir, { recursive: true, mode: 0o700 });
    mkdirSync(join(this.config.workDir, 'tmp'), {
      recursive: true,
      mode: 0o700,
    });

    const env: NodeJS.ProcessEnv = {
      PATH: '/usr/local/bin:/usr/bin:/bin:/usr/sbin:/sbin',
      HOME: this.config.dshHome,
      TMPDIR: join(this.config.workDir, 'tmp'),
      LANG: 'C.UTF-8',
      LC_ALL: 'C.UTF-8',
      TZ: 'UTC',
      DSH_HOME: this.config.dshHome,
      DSH_AGENTS_HOME: this.config.agentsHome,
      DSH_TELEMETRY_DISABLED: '1',
    };
    if (this.config.baseUrl !== undefined)
      env.DEEPSEEK_BASE_URL = this.config.baseUrl;
    if (this.config.apiKey !== undefined)
      env.DEEPSEEK_API_KEY = this.config.apiKey;
    if (this.config.googleApiKey !== undefined)
      env.GOOGLE_API_KEY = this.config.googleApiKey;

    const child = spawn(
      this.config.nodePath,
      [this.config.binPath, '--profile', this.config.profile],
      { cwd: this.config.workDir, env, stdio: ['pipe', 'pipe', 'pipe'] },
    );
    this.child = child;
    this.exitReason = undefined;

    let stderr = '';
    child.stderr?.setEncoding('utf8');
    child.stderr?.on('data', (chunk: string) => {
      if (stderr.length < 16_384) stderr += chunk;
    });
    child.once('exit', (code, signal) => {
      this.exitReason = new Error(
        `DSH exited (code=${String(code)}, signal=${String(signal)})${stderr === '' ? '' : `: ${stderr.trim().slice(-500)}`}`,
      );
      this.transport?.close(this.exitReason.message);
    });
    child.once('error', (error) => {
      this.exitReason = error;
      this.transport?.close(error.message);
    });

    if (child.stdin === null || child.stdout === null) {
      child.kill('SIGKILL');
      throw new Error('DSH stdio pipes are unavailable');
    }

    const transport = new JsonRpcLineTransport(child.stdout, child.stdin);
    transport.onNotification((method, params) => {
      if (method !== 'session.event') return;
      const payload = params as SessionEventParams;
      if (payload.sessionId !== this.config.sessionId) return;
      if (payload.event === undefined) return;
      this.events.push(payload.event);
      this.emit(payload.event);
    });
    transport.onRequest((method, params) => this.onHostRequest(method, params));
    transport.start();
    this.transport = transport;

    const spawnTimeout = this.config.spawnTimeoutMs ?? DEFAULT_SPAWN_TIMEOUT_MS;
    try {
      await transport.request(
        'initialize',
        {
          cwd: this.config.workDir,
          provider: this.config.provider,
          model: this.config.model,
          approvalRequests: false,
          // بدون هذا العلم يبقى السؤال داخل DSH ولا يصل إلى الطالب.
          capabilities: { userQuestions: true },
        },
        spawnTimeout,
      );
    } catch (error) {
      this.transport?.close('DSH initialize failed');
      this.transport = undefined;
      child.kill('SIGKILL');
      this.child = undefined;
      throw error;
    }

    this.started = true;
  }

  /** يوجّه طلب DSH إلينا؛ غير المعروف يُرفض صراحةً بدل تعليق الدور. */
  private async onHostRequest(
    method: string,
    params: unknown,
  ): Promise<unknown> {
    if (method !== 'user-question/ask') {
      throw new Error(`Unsupported request ${method}`);
    }

    const request = params as DshUserQuestionRequest;
    if (request?.sessionId !== this.config.sessionId) {
      throw new Error('user-question/ask belongs to another session');
    }

    const handler = this.questionHandler;
    if (handler === undefined) {
      return { cancelled: true } satisfies DshUserQuestionResult;
    }
    return handler(request);
  }

  private async tryResume(): Promise<boolean> {
    const transport = this.requireTransport();
    try {
      await transport.request(
        'session/resume',
        {
          sessionId: this.config.sessionId,
          ...(this.config.permissionMode === undefined
            ? {}
            : { permissionMode: this.config.permissionMode }),
        },
        30_000,
      );
      return true;
    } catch (error) {
      if (error instanceof JsonRpcError && /not found/i.test(error.message))
        return false;
      if (error instanceof Error && this.exitReason !== undefined) {
        throw this.exitReason;
      }
      throw error;
    }
  }

  private lastAssistantText(): string {
    for (let index = this.events.length - 1; index >= 0; index -= 1) {
      const event = this.events[index];
      if (event === undefined) continue;
      const text = assistantTextOf(event);
      if (text !== '') return text;
    }
    return '';
  }

  private emit(event: DshSessionEvent): void {
    const listener = this.listener;
    if (listener === undefined) return;
    try {
      listener(event);
    } catch {
      // مستمع معطوب لا يوقف قراءة الأحداث من DSH.
    }
  }

  private requireTransport(): JsonRpcLineTransport {
    if (this.transport === undefined) {
      throw new Error(
        this.exitReason?.message ?? 'DSH transport is not connected',
      );
    }
    return this.transport;
  }

  private waitForExit(
    child: ChildProcess,
    timeoutMs: number,
  ): Promise<boolean> {
    if (child.exitCode !== null || child.signalCode !== null)
      return Promise.resolve(true);
    return new Promise((resolve) => {
      const timer = setTimeout(() => {
        child.off('exit', onExit);
        resolve(false);
      }, timeoutMs);
      timer.unref();
      const onExit = (): void => {
        clearTimeout(timer);
        resolve(true);
      };
      child.once('exit', onExit);
    });
  }
}
