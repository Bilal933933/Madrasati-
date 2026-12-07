import {
  existsSync,
  mkdirSync,
  readFileSync,
  readdirSync,
  rmSync,
  writeFileSync,
} from 'node:fs';
import { join } from 'node:path';
import type { RagResult } from '../../src/shared/knowledge/rag.service.js';
import {
  evaluateAnswer,
  evaluateRetrieval,
  type AnswerEvaluation,
  type RetrievalEvaluation,
} from './evaluate.js';
import {
  ask,
  authHeader,
  callJson,
  createThread,
  deleteThread,
  getThread,
  liveConfigFromEnv,
  loginStudent,
  signTicket,
  type LiveConfig,
  type StudentSession,
} from './http.js';

const LIVE = process.env.AI_LIVE === '1';

interface RetrievalReport {
  userId: number;
  gradeId: number | null;
  results: Array<{
    label: string;
    question: string;
    subjectId: number;
    terms: string[];
    latencyMs: number;
    result: RagResult;
  }>;
}

const ANSWER_QUESTION =
  'اشرح لي الفاعل في الجملة الاسمية، مع مثال بسيط يناسب الصف الرابع.';
const FOLLOW_UP_QUESTION = 'أعطني مثالًا آخر على الفاعل.';
const ANSWER_TERMS = ['الفاعل', 'المبتدأ', 'الخبر', 'الجملة'];

interface LiveRecord {
  stage: string;
  name: string;
  passed: boolean;
  detail: Record<string, unknown>;
}

const records: LiveRecord[] = [];

function record(entry: LiveRecord): void {
  records.push(entry);
}

function writeReport(config: LiveConfig): void {
  mkdirSync(config.artifactDir, { recursive: true });
  const path = join(config.artifactDir, 'live-report.json');
  writeFileSync(
    path,
    JSON.stringify({ generatedAt: new Date().toISOString(), records }, null, 2),
    'utf8',
  );
  console.log(`\nتقرير الاختبار الحي: ${path}`);
}

/** يحذف ملفات جلسة DSH لمحادثة أنشأها هذا الاختبار فقط (بيئة بلا جسر). */
function removeSessionFiles(threadId: number): string[] {
  const dshHome = process.env.LIVE_AGENT_DSH_HOME;
  const workRoot = process.env.LIVE_AGENT_WORK_ROOT;
  if (dshHome === undefined || workRoot === undefined) return [];

  const removed: string[] = [];
  const workDir = join(workRoot, `thread-${threadId}`);
  if (existsSync(workDir)) {
    rmSync(workDir, { recursive: true, force: true });
    removed.push(workDir);
  }

  const sessionsDir = join(dshHome, 'sessions');
  if (existsSync(sessionsDir)) {
    for (const entry of readdirSync(sessionsDir)) {
      if (!entry.includes(`thread-${threadId}--`)) continue;
      const path = join(sessionsDir, entry);
      rmSync(path, { recursive: true, force: true });
      removed.push(path);
    }
  }
  return removed;
}

(LIVE ? describe : describe.skip)('المساعد الذكي — اختبار حي', () => {
  jest.setTimeout(240_000);

  let config: LiveConfig;
  let session: StudentSession;
  let retrieval: RetrievalReport;
  let threadId: number | undefined;
  const createdThreads = new Set<number>();

  const trackThread = (id: number): number => {
    createdThreads.add(id);
    return id;
  };

  beforeAll(async () => {
    config = liveConfigFromEnv();
    session = await loginStudent(config);
    retrieval = JSON.parse(
      readFileSync(join(config.artifactDir, 'retrieval.json'), 'utf8'),
    ) as RetrievalReport;
  });

  afterAll(async () => {
    if (config === undefined) return;

    for (const id of createdThreads) {
      // النسخة المفعّلة توقف عملية DSH أولًا؛ غياب الجسر يُرجع 503 في هذه
      // البيئة، ثم تحذف النسخة المعطّلة صف القاعدة (SKIPPED)، وأخيرًا نزيل
      // ملفات الجلسة التي أنشأها هذا الاختبار وحده.
      const stopped = await deleteThread(config.aiUrl, session.ticket, id);
      let cleanup = await deleteThread(
        config.aiDisabledUrl,
        session.ticket,
        id,
      );
      if (cleanup.status !== 200 && cleanup.status !== 404) {
        cleanup = await deleteThread(config.aiUrl, session.ticket, id);
      }
      const removedFiles = removeSessionFiles(id);
      record({
        stage: 'تنظيف',
        name: `حذف المحادثة ${id}`,
        passed: cleanup.status === 200 || cleanup.status === 404,
        detail: {
          stopStatus: stopped.status,
          status: cleanup.status,
          message: cleanup.body.message,
          removedFiles,
        },
      });
    }
    writeReport(config);
  });

  it('يسجّل الطالب ويحصل على تذكرة AI صالحة', () => {
    expect(typeof session.userId).toBe('number');
    expect(session.userId).toBeGreaterThan(0);
    expect(session.ticket.split('.')).toHaveLength(3);
    expect(retrieval.userId).toBe(session.userId);
    expect(retrieval.gradeId).toBe(4);
    record({
      stage: 'مصادقة',
      name: 'دخول الطالب وإصدار التذكرة',
      passed: true,
      detail: {
        userId: session.userId,
        userName: session.userName,
        gradeId: retrieval.gradeId,
      },
    });
  });

  for (const testCase of [
    'نحو: الفاعل',
    'علوم: أجزاء النبات',
    'رياضيات: الكسور',
  ]) {
    it(`الاسترجاع — ${testCase}`, () => {
      const entry = retrieval.results.find((item) => item.label === testCase);
      if (entry === undefined)
        throw new Error(`لا نتيجة استرجاع لـ${testCase}`);

      const evaluation: RetrievalEvaluation = evaluateRetrieval(
        entry.result,
        entry.terms,
        entry.latencyMs,
      );

      record({
        stage: 'استرجاع',
        name: testCase,
        passed: evaluation.hardIssues.length === 0,
        detail: {
          question: entry.question,
          ...evaluation,
          lessonTitles: entry.result.lessons.map((lesson) => lesson.title),
        },
      });

      expect(evaluation.hardIssues).toEqual([]);
      expect(evaluation.contentChars).toBeGreaterThan(50);
    });
  }

  it('يسأل سؤالًا منهجيًا ويقيّم الرد', async () => {
    threadId = trackThread(await createThread(config, session.ticket));

    const startedAt = Date.now();
    const response = await ask(
      config.aiUrl,
      session.ticket,
      threadId,
      ANSWER_QUESTION,
    );
    const reply = response.body.reply ?? '';
    const evaluation: AnswerEvaluation = evaluateAnswer(
      ANSWER_QUESTION,
      reply,
      ANSWER_TERMS,
    );

    record({
      stage: 'إجابة',
      name: 'سؤال منهجي أول',
      passed: response.status === 200 && evaluation.hardIssues.length === 0,
      detail: {
        question: ANSWER_QUESTION,
        status: response.status,
        latencyMs: Date.now() - startedAt,
        ...evaluation,
        replyPreview: reply.slice(0, 400),
      },
    });

    expect(response.status).toBe(200);
    expect(typeof reply).toBe('string');
    expect(reply.trim()).not.toBe('');
    expect(evaluation.hardIssues).toEqual([]);
  });

  it('يحفظ الدورين ويستأنف نفس المحادثة في سؤال متابعة', async () => {
    if (threadId === undefined) throw new Error('لم تُنشأ المحادثة بعد');

    const response = await ask(
      config.aiUrl,
      session.ticket,
      threadId,
      FOLLOW_UP_QUESTION,
    );
    const reply = response.body.reply ?? '';
    const thread = await getThread(config.aiUrl, session.ticket, threadId);
    const messages = thread.body.messages ?? [];
    const senders = messages.map((message) => message.sender);
    const evaluation = evaluateAnswer(FOLLOW_UP_QUESTION, reply, ANSWER_TERMS);
    const passed =
      response.status === 200 &&
      evaluation.hardIssues.length === 0 &&
      messages.length === 4 &&
      senders.join(',') === 'USER,ASSISTANT,USER,ASSISTANT' &&
      typeof thread.body.title === 'string' &&
      thread.body.title !== '';

    record({
      stage: 'إجابة',
      name: 'متابعة وحفظ الرسائل',
      passed,
      detail: {
        question: FOLLOW_UP_QUESTION,
        status: response.status,
        messageCount: messages.length,
        senders,
        title: thread.body.title,
        ...evaluation,
        replyPreview: reply.slice(0, 400),
      },
    });

    expect(response.status).toBe(200);
    expect(evaluation.hardIssues).toEqual([]);
    expect(messages).toHaveLength(4);
    expect(senders).toEqual(['USER', 'ASSISTANT', 'USER', 'ASSISTANT']);
    expect(thread.body.title).toBeTruthy();
  });

  it('يرفض الطلب بلا تذكرة أو بتذكرة فاسدة', async () => {
    const missing = await callJson(config.aiUrl + '/api/threads', {
      method: 'GET',
    });
    const invalid = await callJson(config.aiUrl + '/api/threads', {
      method: 'GET',
      headers: { Authorization: 'Bearer not-a-ticket' },
    });
    const admin = await callJson(config.aiUrl + '/api/threads', {
      method: 'GET',
      headers: authHeader(
        signTicket(config.serviceSecret, {
          sub: session.userId,
          role: 'admin',
        }),
      ),
    });

    const passed =
      missing.status === 401 && invalid.status === 401 && admin.status === 401;
    record({
      stage: 'أخطاء',
      name: 'رفض المصادقة',
      passed,
      detail: {
        missing: missing.status,
        invalid: invalid.status,
        adminRole: admin.status,
      },
    });

    expect(missing.status).toBe(401);
    expect(invalid.status).toBe(401);
    expect(admin.status).toBe(401);
  });

  it('يرفض نصًا فارغًا قبل تشغيل الدور', async () => {
    if (threadId === undefined) throw new Error('لم تُنشأ المحادثة بعد');

    const before = await getThread(config.aiUrl, session.ticket, threadId);
    const response = await ask(config.aiUrl, session.ticket, threadId, '');
    const after = await getThread(config.aiUrl, session.ticket, threadId);
    const beforeCount = before.body.messages?.length ?? 0;
    const afterCount = after.body.messages?.length ?? 0;

    record({
      stage: 'أخطاء',
      name: 'رفض النص الفارغ',
      passed: response.status === 400 && beforeCount === afterCount,
      detail: { status: response.status, beforeCount, afterCount },
    });

    expect(response.status).toBe(400);
    expect(afterCount).toBe(beforeCount);
  });

  it('يرفض محادثة غير موجودة أو يملكها طالب آخر', async () => {
    const missing = await ask(
      config.aiUrl,
      session.ticket,
      9_999_999,
      'سؤال على محادثة غير موجودة',
    );
    if (threadId === undefined) throw new Error('لم تُنشأ المحادثة بعد');
    const foreign = await getThread(
      config.aiUrl,
      signTicket(config.serviceSecret, { sub: 999_999, role: 'student' }),
      threadId,
    );

    const passed = missing.status === 404 && foreign.status === 404;
    record({
      stage: 'أخطاء',
      name: 'الملكية والوجود',
      passed,
      detail: { missingThread: missing.status, foreignOwner: foreign.status },
    });

    expect(missing.status).toBe(404);
    expect(foreign.status).toBe(404);
  });

  it('يعيد 503 واضحًا حين يكون مشغّل المساعد معطّلًا', async () => {
    const id = trackThread(await createThread(config, session.ticket));
    const response = await ask(
      config.aiDisabledUrl,
      session.ticket,
      id,
      'سؤال عندما يكون المساعد معطّلًا',
    );
    const message = response.body.message ?? '';

    record({
      stage: 'أخطاء',
      name: 'مشغّل معطّل',
      passed: response.status === 503 && message.includes('غير مفعّل'),
      detail: { status: response.status, message },
    });

    expect(response.status).toBe(503);
    expect(message).toContain('غير مفعّل');
  });

  it('يعرض مقاييس مجمّعة للمشغّل', async () => {
    const response = await callJson<{
      enabled?: boolean;
      sessions?: unknown;
      queue?: unknown;
      totals?: { prompts?: number };
      latencyMs?: unknown;
    }>(config.aiUrl + '/api/agent/metrics', {
      method: 'GET',
      headers: authHeader(session.ticket),
    });

    const body = response.body;
    const passed =
      response.status === 200 &&
      body.enabled === true &&
      body.sessions !== undefined &&
      body.queue !== undefined &&
      typeof body.totals?.prompts === 'number';

    record({
      stage: 'أخطاء',
      name: 'لقطة المقاييس',
      passed,
      detail: { status: response.status, body },
    });

    expect(response.status).toBe(200);
    expect(body.enabled).toBe(true);
    expect(body.totals?.prompts).toBeGreaterThanOrEqual(1);
  });
});
