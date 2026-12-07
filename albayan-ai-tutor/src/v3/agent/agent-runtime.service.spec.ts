import { ConfigService } from '@nestjs/config';
import { mkdirSync, rmSync } from 'node:fs';
import { join } from 'node:path';
import { AgentRuntimeService } from './agent-runtime.service.js';
import type { ContextService } from '../../shared/student-context/context.service.js';
import type { LoggerService } from '../../shared/common/logger/logger.service.js';
import type { RagService } from '../../shared/knowledge/rag.service.js';
import type { DshSession, DshSessionConfig } from './dsh-session.js';

const BASE = '/tmp/opencode/albayan-runtime-test';

class FakeSession {
  stopped = 0;
  readonly config: DshSessionConfig;
  readonly prompts: string[] = [];
  private resolvePrompt:
    ((value: { reply: string; resumed: boolean }) => void) | undefined;
  private rejectPrompt: ((error: Error) => void) | undefined;

  constructor(config: DshSessionConfig) {
    this.config = config;
  }

  prompt(text: string): Promise<{ reply: string; resumed: boolean }> {
    this.prompts.push(text);
    return new Promise((resolve, reject) => {
      this.resolvePrompt = resolve;
      this.rejectPrompt = reject;
    });
  }

  reply(text = 'ok'): void {
    this.resolvePrompt?.({ reply: text, resumed: true });
  }

  fail(error: Error): void {
    this.rejectPrompt?.(error);
    this.resolvePrompt = undefined;
    this.rejectPrompt = undefined;
  }

  stop(): void {
    this.stopped += 1;
    this.rejectPrompt?.(new Error('DSH session stopped'));
    this.rejectPrompt = undefined;
    this.resolvePrompt = undefined;
  }
}

class TestRuntime extends AgentRuntimeService {
  readonly created: FakeSession[] = [];

  protected override createSession(config: DshSessionConfig): DshSession {
    const session = new FakeSession(config);
    this.created.push(session);
    return session as unknown as DshSession;
  }
}

function build(
  overrides: Record<string, string> = {},
  contextService?: ContextService,
  rag?: RagService,
): TestRuntime {
  const config = new ConfigService({
    AGENT_RUNTIME_ENABLED: 'true',
    AGENT_DSH_BIN: process.execPath,
    AGENT_DSH_HOME: join(BASE, 'home'),
    AGENT_WORK_ROOT: join(BASE, 'work'),
    AGENT_RUNTIME_MAX_SESSIONS: '2',
    AGENT_RUNTIME_IDLE_MS: '1',
    ...overrides,
  });
  const logger = {
    debug: jest.fn(),
    info: jest.fn(),
    warn: jest.fn(),
    error: jest.fn(),
  } as unknown as LoggerService;
  return new TestRuntime(
    config,
    contextService ?? ({} as ContextService),
    rag ?? ({} as RagService),
    logger,
  );
}

function studentDeps(): { context: ContextService; rag: RagService } {
  return {
    context: {
      getStudentProfileContext: jest.fn().mockResolvedValue({
        student: { name: 'طالب' },
        placement: {
          gradeId: 8,
          gradeName: 'الثالث',
          stageName: 'إعدادي',
          semesterName: 'أول',
          currentSubjectId: 5,
          currentSubjectName: 'عربي',
        },
      }),
      getStudentQuestionData: jest.fn().mockResolvedValue({
        category: 'performance',
        data: {
          attemptsCount: 0,
          passedCount: 0,
          averageScore: 0,
          bestScore: 0,
          weakestExamType: null,
        },
      }),
    } as unknown as ContextService,
    rag: {
      retrieve: jest.fn().mockResolvedValue({ contentWindow: '' }),
    } as unknown as RagService,
  };
}

/** خطأ حصة كما يعيده المزوّد داخل رسالة DSH. */
function quotaError(): Error {
  return new Error(
    '{"error":{"code": 429, "message":"RESOURCE_EXHAUSTED quota exceeded. Please retry in 30s."}}',
  );
}

describe('AgentRuntimeService', () => {
  beforeEach(() => {
    rmSync(BASE, { recursive: true, force: true });
    mkdirSync(BASE, { recursive: true });
  });

  afterEach(() => {
    rmSync(BASE, { recursive: true, force: true });
  });

  it('fails closed when the runtime is disabled', async () => {
    const runtime = build({ AGENT_RUNTIME_ENABLED: 'false' });
    await expect(
      runtime.prompt({ threadId: 1, text: 'hi' }),
    ).rejects.toMatchObject({
      status: 503,
    });
    expect(runtime.enabled).toBe(false);
  });

  it('derives the DSH session id from the thread and reuses one process', async () => {
    const runtime = build();
    const first = runtime.prompt({ threadId: 7, text: 'one' });
    await new Promise((resolve) => setImmediate(resolve));
    expect(runtime.created).toHaveLength(1);
    expect(runtime.created[0].config.sessionId).toBe('thread-7');
    runtime.created[0].reply('answer one');
    await expect(first).resolves.toEqual({
      reply: 'answer one',
      sessionId: 'thread-7',
      resumed: true,
    });

    const second = runtime.prompt({ threadId: 7, text: 'two' });
    await new Promise((resolve) => setImmediate(resolve));
    expect(runtime.created).toHaveLength(1);
    runtime.created[0].reply('answer two');
    await expect(second).resolves.toEqual({
      reply: 'answer two',
      sessionId: 'thread-7',
      resumed: true,
    });
  });

  it('queues a second prompt on the same thread and runs it after the first', async () => {
    const runtime = build();
    const first = runtime.prompt({ threadId: 3, text: 'slow' });
    await new Promise((resolve) => setImmediate(resolve));

    const second = runtime.prompt({ threadId: 3, text: 'next' });
    await new Promise((resolve) => setImmediate(resolve));

    expect(runtime.created).toHaveLength(1);
    expect(runtime.created[0].prompts).toEqual(['slow']);

    runtime.created[0].reply('one');
    await expect(first).resolves.toMatchObject({ reply: 'one' });

    await new Promise((resolve) => setImmediate(resolve));
    expect(runtime.created[0].prompts).toEqual(['slow', 'next']);

    runtime.created[0].reply('two');
    await expect(second).resolves.toMatchObject({ reply: 'two' });
  });

  it('creates one session when two prompts for a new thread arrive in the same tick', async () => {
    const runtime = build();
    const first = runtime.prompt({ threadId: 20, text: 'first' });
    const second = runtime.prompt({ threadId: 20, text: 'second' });

    await new Promise((resolve) => setImmediate(resolve));
    expect(runtime.created).toHaveLength(1);
    expect(runtime.created[0].prompts).toEqual(['first']);

    runtime.created[0].reply('one');
    await expect(first).resolves.toMatchObject({ reply: 'one' });

    await new Promise((resolve) => setImmediate(resolve));
    expect(runtime.created[0].prompts).toEqual(['first', 'second']);
    runtime.created[0].reply('two');
    await expect(second).resolves.toMatchObject({ reply: 'two' });
  });

  it('passes the student permission mode to new DSH sessions', async () => {
    const runtime = build();
    const pending = runtime.prompt({ threadId: 21, text: 'hi' });
    await new Promise((resolve) => setImmediate(resolve));

    expect(runtime.created[0].config.permissionMode).toBe('student');

    runtime.created[0].reply();
    await pending;
  });

  it('switches to the next flash-lite model when the provider quota is exhausted', async () => {
    const runtime = build({
      AGENT_MODEL: 'primary-lite',
      AGENT_MODEL_FALLBACKS: 'backup-lite, third-lite',
    });

    const pending = runtime.prompt({ threadId: 41, text: 'سؤال منهجي' });
    await new Promise((resolve) => setImmediate(resolve));
    expect(runtime.created[0].config.model).toBe('primary-lite');

    runtime.created[0].fail(quotaError());
    await new Promise((resolve) => setImmediate(resolve));

    expect(runtime.created).toHaveLength(2);
    expect(runtime.created[0].stopped).toBe(1);
    expect(runtime.created[1].config.model).toBe('backup-lite');
    expect(runtime.created[1].config.sessionId).toBe('thread-41');
    expect(runtime.created[1].prompts).toEqual(['سؤال منهجي']);

    runtime.created[1].reply('إجابة بديلة');
    await expect(pending).resolves.toMatchObject({ reply: 'إجابة بديلة' });
    expect(runtime.metrics().totals.modelFallbacks).toBe(1);
  });

  it('keeps using the switched model for later turns on the same thread', async () => {
    const runtime = build({
      AGENT_MODEL: 'primary-lite',
      AGENT_MODEL_FALLBACKS: 'backup-lite',
    });

    const first = runtime.prompt({ threadId: 42, text: 'الأول' });
    await new Promise((resolve) => setImmediate(resolve));
    runtime.created[0].fail(quotaError());
    await new Promise((resolve) => setImmediate(resolve));
    runtime.created[1].reply('واحد');
    await first;

    const second = runtime.prompt({ threadId: 42, text: 'الثاني' });
    await new Promise((resolve) => setImmediate(resolve));

    expect(runtime.created).toHaveLength(2);
    expect(runtime.created[1].prompts).toEqual(['الأول', 'الثاني']);
    runtime.created[1].reply('اثنان');
    await expect(second).resolves.toMatchObject({ reply: 'اثنان' });
  });

  it('creates new sessions on an available model while the primary cools down', async () => {
    const runtime = build({
      AGENT_MODEL: 'primary-lite',
      AGENT_MODEL_FALLBACKS: 'backup-lite',
    });

    const first = runtime.prompt({ threadId: 43, text: 'أول' });
    await new Promise((resolve) => setImmediate(resolve));
    runtime.created[0].fail(quotaError());
    await new Promise((resolve) => setImmediate(resolve));
    runtime.created[1].reply('تم');
    await first;

    const second = runtime.prompt({ threadId: 44, text: 'ثانٍ' });
    await new Promise((resolve) => setImmediate(resolve));

    expect(runtime.created).toHaveLength(3);
    expect(runtime.created[2].config.model).toBe('backup-lite');
    runtime.created[2].reply('تم');
    await second;
  });

  it('switches to the next model when the provider reports the model unavailable', async () => {
    const runtime = build({
      AGENT_MODEL: 'retired-lite',
      AGENT_MODEL_FALLBACKS: 'backup-lite',
    });

    const pending = runtime.prompt({ threadId: 52, text: 'سؤال' });
    await new Promise((resolve) => setImmediate(resolve));
    runtime.created[0].fail(
      new Error(
        '{"error":{"code": 404, "message":"models/retired-lite is not found"}}',
      ),
    );
    await new Promise((resolve) => setImmediate(resolve));

    expect(runtime.created).toHaveLength(2);
    expect(runtime.created[1].config.model).toBe('backup-lite');
    runtime.created[1].reply('تم');
    await expect(pending).resolves.toMatchObject({ reply: 'تم' });
  });

  it('switches to the next API key before changing the model', async () => {
    const runtime = build({
      AGENT_MODEL: 'primary-lite',
      AGENT_MODEL_FALLBACKS: 'backup-lite',
      GEMINI_API_KEY: 'key-one',
      GEMINI_API_KEY_2: 'key-two',
      GEMINI_API_KEY_3: 'key-three',
    });

    const pending = runtime.prompt({ threadId: 60, text: 'سؤال' });
    await new Promise((resolve) => setImmediate(resolve));
    expect(runtime.created[0].config.model).toBe('primary-lite');
    expect(runtime.created[0].config.googleApiKey).toBe('key-one');

    runtime.created[0].fail(quotaError());
    await new Promise((resolve) => setImmediate(resolve));

    expect(runtime.created).toHaveLength(2);
    expect(runtime.created[1].config.model).toBe('primary-lite');
    expect(runtime.created[1].config.googleApiKey).toBe('key-two');
    expect(runtime.created[1].config.sessionId).toBe('thread-60');
    expect(runtime.created[1].prompts).toEqual(['سؤال']);

    runtime.created[1].reply('تم');
    await expect(pending).resolves.toMatchObject({ reply: 'تم' });
    expect(runtime.metrics().totals.modelFallbacks).toBe(1);
  });

  it('changes the model only after every key of the current one is exhausted', async () => {
    const runtime = build({
      AGENT_MODEL: 'primary-lite',
      AGENT_MODEL_FALLBACKS: 'backup-lite',
      GEMINI_API_KEY: 'key-one',
      GEMINI_API_KEY_2: 'key-two',
    });

    const pending = runtime.prompt({ threadId: 61, text: 'سؤال' });
    await new Promise((resolve) => setImmediate(resolve));
    runtime.created[0].fail(quotaError());
    await new Promise((resolve) => setImmediate(resolve));

    runtime.created[1].fail(quotaError());
    await new Promise((resolve) => setImmediate(resolve));

    expect(runtime.created).toHaveLength(3);
    expect(runtime.created[2].config.model).toBe('backup-lite');
    expect(runtime.created[2].config.googleApiKey).toBe('key-one');

    runtime.created[2].reply('تم');
    await expect(pending).resolves.toMatchObject({ reply: 'تم' });
  });

  it('marks every key of a retired model as unavailable', async () => {
    const runtime = build({
      AGENT_MODEL: 'retired-lite',
      AGENT_MODEL_FALLBACKS: 'backup-lite',
      GEMINI_API_KEY: 'key-one',
      GEMINI_API_KEY_2: 'key-two',
    });

    const pending = runtime.prompt({ threadId: 62, text: 'سؤال' });
    await new Promise((resolve) => setImmediate(resolve));
    runtime.created[0].fail(
      new Error('{"error":{"code": 404, "message":"model is not found"}}'),
    );
    await new Promise((resolve) => setImmediate(resolve));

    expect(runtime.created).toHaveLength(2);
    expect(runtime.created[1].config.model).toBe('backup-lite');
    expect(runtime.created[1].config.googleApiKey).toBe('key-one');

    runtime.created[1].reply('تم');
    await expect(pending).resolves.toMatchObject({ reply: 'تم' });
  });

  it('creates new sessions on the next key while the first one cools down', async () => {
    const runtime = build({
      AGENT_MODEL: 'primary-lite',
      AGENT_MODEL_FALLBACKS: 'backup-lite',
      GEMINI_API_KEY: 'key-one',
      GEMINI_API_KEY_2: 'key-two',
    });

    const first = runtime.prompt({ threadId: 63, text: 'أول' });
    await new Promise((resolve) => setImmediate(resolve));
    runtime.created[0].fail(quotaError());
    await new Promise((resolve) => setImmediate(resolve));
    runtime.created[1].reply('تم');
    await first;

    const second = runtime.prompt({ threadId: 64, text: 'ثانٍ' });
    await new Promise((resolve) => setImmediate(resolve));

    expect(runtime.created).toHaveLength(3);
    expect(runtime.created[2].config.model).toBe('primary-lite');
    expect(runtime.created[2].config.googleApiKey).toBe('key-two');
    runtime.created[2].reply('تم');
    await second;
  });

  it('switches before the request when another turn exhausted the session model', async () => {
    const runtime = build({
      AGENT_MODEL: 'primary-lite',
      AGENT_MODEL_FALLBACKS: 'backup-lite',
    });

    const warm = runtime.prompt({ threadId: 50, text: 'تسخين' });
    await new Promise((resolve) => setImmediate(resolve));
    runtime.created[0].reply('تم');
    await warm;

    const exhausted = runtime.prompt({ threadId: 51, text: 'استنفاد' });
    await new Promise((resolve) => setImmediate(resolve));
    runtime.created[1].fail(quotaError());
    await new Promise((resolve) => setImmediate(resolve));
    runtime.created[2].reply('بديل');
    await exhausted;

    const next = runtime.prompt({ threadId: 50, text: 'لاحق' });
    await new Promise((resolve) => setImmediate(resolve));

    expect(runtime.created).toHaveLength(4);
    expect(runtime.created[0].stopped).toBe(1);
    expect(runtime.created[3].config.model).toBe('backup-lite');
    expect(runtime.created[3].prompts).toEqual(['لاحق']);
    runtime.created[3].reply('جواب');
    await expect(next).resolves.toMatchObject({ reply: 'جواب' });
    expect(runtime.metrics().totals.modelFallbacks).toBe(2);
  });

  it('fails with 502 when every model in the chain is exhausted', async () => {
    const runtime = build({
      AGENT_MODEL: 'primary-lite',
      AGENT_MODEL_FALLBACKS: 'backup-lite',
    });

    const pending = runtime.prompt({ threadId: 45, text: 'سؤال' });
    await new Promise((resolve) => setImmediate(resolve));
    runtime.created[0].fail(quotaError());
    await new Promise((resolve) => setImmediate(resolve));

    expect(runtime.created).toHaveLength(2);
    runtime.created[1].fail(quotaError());
    await expect(pending).rejects.toMatchObject({ status: 502 });
    expect(runtime.created).toHaveLength(2);
    expect(runtime.metrics().totals.modelFallbacks).toBe(1);
  });

  it('evicts the least-recently-used idle session at the cap, and queues a new thread when all are busy', async () => {
    const runtime = build();
    const one = runtime.prompt({ threadId: 1, text: 'a' });
    await new Promise((resolve) => setImmediate(resolve));
    runtime.created[0].reply();
    await one;

    const two = runtime.prompt({ threadId: 2, text: 'b' });
    await new Promise((resolve) => setImmediate(resolve));
    runtime.created[1].reply();
    await two;

    // Cap is 2 and both are idle: the oldest (thread-1) goes.
    const three = runtime.prompt({ threadId: 3, text: 'c' });
    await new Promise((resolve) => setImmediate(resolve));
    expect(runtime.created).toHaveLength(3);
    expect(runtime.created[0].stopped).toBe(1);
    expect(runtime.created[1].stopped).toBe(0);
    runtime.created[2].reply();
    await three;

    // Both live sessions busy: a third distinct thread waits, then starts
    // when one of them finishes.
    const busy1 = runtime.prompt({ threadId: 3, text: 'x' });
    await new Promise((resolve) => setImmediate(resolve));
    const busy2 = runtime.prompt({ threadId: 4, text: 'y' });
    await new Promise((resolve) => setImmediate(resolve));
    const waiting = runtime.prompt({ threadId: 5, text: 'z' });
    await new Promise((resolve) => setImmediate(resolve));

    expect(runtime.created).toHaveLength(4);
    expect(runtime.metrics().queue.waiting).toBe(1);

    runtime.created[2].reply();
    await busy1;
    await new Promise((resolve) => setImmediate(resolve));

    expect(runtime.created).toHaveLength(5);
    expect(runtime.created[2].stopped).toBe(1);

    runtime.created[3].reply();
    await busy2;
    runtime.created[4].reply();
    await waiting;
  });

  it('stops the process on demand so the bridge can take the session lock', async () => {
    const runtime = build();
    const pending = runtime.prompt({ threadId: 9, text: 'hi' });
    await new Promise((resolve) => setImmediate(resolve));
    const entries = (
      runtime as unknown as {
        pool: { localSessions(): Map<string, { session: FakeSession }> };
      }
    ).pool.localSessions();
    expect(entries.has('thread-9')).toBe(true);

    await runtime.stop(9);
    expect(runtime.created[0].stopped).toBe(1);
    expect(entries.has('thread-9')).toBe(false);
    await pending.catch(() => undefined);
  });

  it('closes sessions that exceed the idle timeout', async () => {
    const runtime = build();
    const pending = runtime.prompt({ threadId: 11, text: 'hi' });
    await new Promise((resolve) => setImmediate(resolve));
    runtime.created[0].reply();
    await pending;

    const entries = (
      runtime as unknown as {
        pool: { localSessions(): Map<string, { lastUsed: number }> };
      }
    ).pool.localSessions();
    entries.get('thread-11')!.lastUsed = 0;

    await (runtime as unknown as { sweepIdle(): Promise<void> }).sweepIdle();
    expect(entries.size).toBe(0);
    expect(runtime.created[0].stopped).toBe(1);
  });

  it('caps live sessions per student and evicts that student idle session first', async () => {
    const deps = studentDeps();
    const runtime = build(
      { AGENT_RUNTIME_MAX_SESSIONS_PER_USER: '1' },
      deps.context,
      deps.rag,
    );
    const first = runtime.prompt({ threadId: 1, userId: 5, text: 'a' });
    await new Promise((resolve) => setImmediate(resolve));
    runtime.created[0].reply();
    await first;

    const second = runtime.prompt({ threadId: 2, userId: 5, text: 'b' });
    await new Promise((resolve) => setImmediate(resolve));

    expect(runtime.created).toHaveLength(2);
    expect(runtime.created[0].stopped).toBe(1);

    runtime.created[1].reply();
    await second;
  });

  it('does not count another student session against the per-student cap', async () => {
    const deps = studentDeps();
    const runtime = build(
      { AGENT_RUNTIME_MAX_SESSIONS_PER_USER: '1' },
      deps.context,
      deps.rag,
    );
    const first = runtime.prompt({ threadId: 1, userId: 5, text: 'a' });
    await new Promise((resolve) => setImmediate(resolve));
    runtime.created[0].reply();
    await first;

    const second = runtime.prompt({ threadId: 2, userId: 6, text: 'b' });
    await new Promise((resolve) => setImmediate(resolve));

    expect(runtime.created).toHaveLength(2);
    expect(runtime.created[0].stopped).toBe(0);

    runtime.created[1].reply();
    await second;
  });

  it('rejects a student who exceeds the pending-requests cap', async () => {
    const deps = studentDeps();
    const runtime = build(
      {
        AGENT_RUNTIME_MAX_SESSIONS: '1',
        AGENT_RUNTIME_MAX_PENDING_PER_USER: '1',
      },
      deps.context,
      deps.rag,
    );
    const running = runtime.prompt({ threadId: 1, userId: 5, text: 'a' });
    await new Promise((resolve) => setImmediate(resolve));

    await expect(
      runtime.prompt({ threadId: 2, userId: 5, text: 'b' }),
    ).rejects.toMatchObject({ status: 429 });

    runtime.created[0].reply();
    await running;
  });

  it('rejects a prompt when the global queue is full', async () => {
    const deps = studentDeps();
    const runtime = build(
      {
        AGENT_RUNTIME_MAX_SESSIONS: '1',
        AGENT_RUNTIME_QUEUE_LIMIT: '1',
      },
      deps.context,
      deps.rag,
    );
    const running = runtime.prompt({ threadId: 1, userId: 1, text: 'a' });
    await new Promise((resolve) => setImmediate(resolve));

    const queued = runtime.prompt({ threadId: 2, userId: 2, text: 'b' });
    await new Promise((resolve) => setImmediate(resolve));
    expect(runtime.metrics().queue.waiting).toBe(1);

    await expect(
      runtime.prompt({ threadId: 3, userId: 3, text: 'c' }),
    ).rejects.toMatchObject({ status: 503 });

    runtime.created[0].reply();
    await running;
    await new Promise((resolve) => setImmediate(resolve));
    runtime.created[1].reply();
    await queued;
  });

  it('drops a queued prompt that waits longer than the queue timeout', async () => {
    const deps = studentDeps();
    const runtime = build(
      {
        AGENT_RUNTIME_MAX_SESSIONS: '1',
        AGENT_RUNTIME_QUEUE_TIMEOUT_MS: '10',
      },
      deps.context,
      deps.rag,
    );
    const running = runtime.prompt({ threadId: 1, userId: 1, text: 'a' });
    await new Promise((resolve) => setImmediate(resolve));

    await expect(
      runtime.prompt({ threadId: 2, userId: 2, text: 'b' }),
    ).rejects.toMatchObject({ status: 503 });
    expect(runtime.metrics().totals.timedOut).toBe(1);

    runtime.created[0].reply();
    await running;
  });

  it('reports aggregate metrics without personal data', async () => {
    const runtime = build();
    const pending = runtime.prompt({ threadId: 30, text: 'hi' });
    await new Promise((resolve) => setImmediate(resolve));

    const live = runtime.metrics();
    expect(live).toMatchObject({
      enabled: true,
      draining: false,
      sessions: { live: 1, busy: 1, max: 2 },
      queue: { active: 1, waiting: 0 },
      totals: { prompts: 1 },
    });
    expect(JSON.stringify(live)).not.toContain('userId');

    runtime.created[0].reply('ok');
    await pending;

    const done = runtime.metrics();
    expect(done.sessions.busy).toBe(0);
    expect(done.totals.completed).toBe(1);
    expect(done.latencyMs.promptAverage).toBeGreaterThanOrEqual(0);
  });

  it('drains: rejects new and queued prompts, waits for the active turn, then stops sessions', async () => {
    const deps = studentDeps();
    const runtime = build(
      { AGENT_RUNTIME_MAX_SESSIONS: '1' },
      deps.context,
      deps.rag,
    );
    const active = runtime.prompt({ threadId: 1, userId: 1, text: 'a' });
    await new Promise((resolve) => setImmediate(resolve));

    const queued = runtime.prompt({ threadId: 2, userId: 2, text: 'b' });
    await new Promise((resolve) => setImmediate(resolve));

    const draining = runtime.drain();
    await expect(queued).rejects.toMatchObject({ status: 503 });
    await expect(
      runtime.prompt({ threadId: 3, userId: 3, text: 'c' }),
    ).rejects.toMatchObject({ status: 503 });

    runtime.created[0].reply('done');
    await active;
    await draining;

    expect(runtime.created[0].stopped).toBe(1);
    expect(runtime.metrics()).toMatchObject({
      draining: true,
      sessions: { live: 0, busy: 0 },
    });
  });

  it('يضيف الملف الأساسي مرة ويسترجع محتوى المنهج وبيانات السؤال عند الحاجة', async () => {
    const contextService = {
      getStudentProfileContext: jest.fn().mockResolvedValue({
        student: { name: 'أحمد' },
        placement: {
          gradeId: 8,
          gradeName: 'الصف الثالث',
          stageName: 'الإعدادي',
          semesterName: 'الفصل الأول',
          currentSubjectId: 5,
          currentSubjectName: 'اللغة العربية',
        },
      }),
      getStudentQuestionData: jest.fn().mockResolvedValue({
        category: 'performance',
        data: {
          attemptsCount: 2,
          passedCount: 1,
          averageScore: 75,
          bestScore: 90,
          weakestExamType: null,
        },
      }),
    };
    const rag = {
      retrieve: jest.fn().mockResolvedValue({ contentWindow: 'شرح الضمير' }),
    };
    const runtime = build(
      {},
      contextService as unknown as ContextService,
      rag as unknown as RagService,
    );
    const statuses: string[] = [];

    const first = runtime.prompt({
      threadId: 12,
      userId: 42,
      text: 'ما نتائج اختباراتي؟',
      onStatus: (status) => statuses.push(status),
    });
    await new Promise((resolve) => setImmediate(resolve));
    runtime.created[0].reply('الإجابة الأولى');
    await first;

    const second = runtime.prompt({
      threadId: 12,
      userId: 42,
      text: 'اشرح الضمير',
    });
    await new Promise((resolve) => setImmediate(resolve));
    runtime.created[0].reply('الإجابة الثانية');
    await second;

    expect(contextService.getStudentProfileContext).toHaveBeenCalledTimes(1);
    expect(contextService.getStudentQuestionData).toHaveBeenCalledTimes(1);
    expect(contextService.getStudentQuestionData).toHaveBeenCalledWith(
      42,
      'performance',
    );
    expect(rag.retrieve).toHaveBeenNthCalledWith(1, 'ما نتائج اختباراتي؟', {
      subjectId: 5,
      gradeId: 8,
    });
    expect(rag.retrieve).toHaveBeenNthCalledWith(2, 'اشرح الضمير', {
      subjectId: 5,
      gradeId: 8,
    });
    expect(runtime.created[0].prompts[0]).toContain('معلومات الطالب الأساسية');
    expect(runtime.created[0].prompts[0]).toContain('نتائج الاختبارات');
    expect(runtime.created[0].prompts[0]).toContain('شرح الضمير');
    expect(runtime.created[0].prompts[1]).not.toContain(
      'معلومات الطالب الأساسية',
    );
    expect(runtime.created[0].prompts[1]).toContain('سؤال الطالب');
    expect(statuses).toEqual(['searching_knowledge', 'generating']);
  });
});
