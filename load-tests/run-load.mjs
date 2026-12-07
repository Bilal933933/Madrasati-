/*
 * محرك حمل المنصة: يقيس الزائر والدروس والاختبارات والامتحانات والمساعد
 * الذكي في تقرير واحد، ولكل سيناريو أرقامه.
 *
 * الأوضاع:
 *   LOAD_MODE=api   — Laravel فقط (بلا AI)، تزامن عالٍ.
 *   LOAD_MODE=full  — رحلة كاملة بأوزان واقعية.
 *   LOAD_MODE=ai    — المساعد الذكي فقط (سلوك ai-load.mjs السابق).
 *
 * LOAD_WRITE=1 يضيف كتابة التقدم (بدء/إكمال درس) وكتابة الامتحان
 * (بدء/إجابة/تسليم) إلى الوضع غير ai. التنظيف مسؤولية load-tests/run.sh.
 *
 * التشغيل: node run-load.mjs
 */
import { pathToFileURL } from 'node:url';
import { writeFileSync } from 'node:fs';
import { Account, loginAccount, sleep } from './lib/client.mjs';
import { buildScenarios, countByStatus, emptyBucket, latencyOf } from './lib/stats.mjs';
import * as visitor from './scenarios/visitor.mjs';
import * as lessons from './scenarios/lessons.mjs';
import * as assessments from './scenarios/assessments.mjs';
import * as exams from './scenarios/exams.mjs';
import * as progress from './scenarios/progress.mjs';
import * as learning from './scenarios/learning.mjs';
import * as examFlow from './scenarios/exam-write.mjs';
import * as ai from './scenarios/ai.mjs';

const MODE = process.env.LOAD_MODE ?? 'full';
const BACKEND = (process.env.MADRASATI_HOST ?? 'http://127.0.0.1:8001').replace(/\/$/, '');
const ORIGIN = (process.env.MADRASATI_ORIGIN ?? BACKEND).replace(/\/$/, '');
const AI_HOST = (process.env.AI_TUTOR_HOST ?? 'http://127.0.0.1:3101').replace(/\/$/, '');
const USERS = Number(process.env.AI_USERS ?? '2');
const THREADS_PER_USER = Math.max(1, Number(process.env.AI_THREADS_PER_USER ?? '1'));
const DURATION_S = Number(process.env.AI_DURATION_S ?? '60');
const MIN_DELAY_MS = Number(process.env.AI_MIN_DELAY_MS ?? '1000');
const MAX_DELAY_MS = Number(process.env.AI_MAX_DELAY_MS ?? '3000');
const EMAIL = process.env.MADRASATI_STUDENT_EMAIL ?? 'student@example.com';
const PASSWORD = process.env.MADRASATI_STUDENT_PASSWORD ?? 'password';
const ARTIFACT = process.env.AI_LOAD_REPORT ?? '/tmp/opencode/ai-load-report.json';
/*
 * حصة Gemini تُحسب بالدقيقة. في الوضع الكامل لا نريد أن يبتلع المساعد
 * بقية القياس ولا أن يستهلك السلسلة كلها فيثبت الفشل: نحدّ بدء الطلبات
 * في الدقيقة (0 = بلا حد، وهو سلوك وضع ai وحده لقياس السقف الفعلي).
 */
const AI_MAX_PER_MIN = Number(
  process.env.LOAD_AI_MAX_PER_MIN || (MODE === 'full' ? '10' : '0'),
);
const WRITE = process.env.LOAD_WRITE === '1';
const EXAM_TITLE =
  process.env.LOAD_EXAM_TITLE ?? 'امتحان حمل — المبتدأ والخبر';

const SCENARIOS = {
  visitor,
  lessons,
  assessments,
  exams,
  progress,
  learning,
  examFlow,
  ai,
};

const WEIGHTS = {
  api: { visitor: 0.35, lessons: 0.35, assessments: 0.2, exams: 0.1 },
  full: {
    visitor: 0.25,
    lessons: 0.3,
    assessments: 0.2,
    exams: 0.1,
    progress: 0.05,
    ai: 0.1,
  },
  ai: { ai: 1 },
};

/* الأوزان عند LOAD_WRITE=1: حصة كل سيناريو من الطلبات، كتابةً وقراءةً. */
const WRITE_WEIGHTS = {
  visitor: 0.2,
  lessons: 0.24,
  assessments: 0.16,
  exams: 0.07,
  progress: 0.04,
  learning: 0.14,
  examFlow: 0.1,
  ai: 0.05,
};

/** اكتشاف معرّفات حقيقية من البيانات بدل تثبيتها في السكربت. */
async function discover(account) {
  const state = {
    stageKey: '',
    gradeKey: '',
    semesterKey: '',
    subjectSlug: '',
    previewSlug: '',
    lessonSlugs: [],
    assessmentIds: [],
    examIds: [],
    writeLessonSlugs: [],
    writeExamId: undefined,
  };
  const warnings = [];

  const stages = await must(account, '/api/explore/stages');
  state.stageKey = stages[0]?.key;
  const grades = await must(account, `/api/explore/stages/${state.stageKey}/grades`);
  state.gradeKey = grades[0]?.key;
  const semesters = await must(
    account,
    `/api/explore/stages/${state.stageKey}/grades/${state.gradeKey}/semesters`,
  );
  state.semesterKey = semesters[0]?.key;
  const subjects = await must(
    account,
    `/api/explore/stages/${state.stageKey}/grades/${state.gradeKey}/semesters/${state.semesterKey}/subjects`,
  );
  state.subjectSlug = subjects[0]?.slug;

  const lessonList = await must(account, '/api/lessons');
  state.lessonSlugs = lessonList
    .map((lesson) => lesson.slug)
    .filter((slug) => typeof slug === 'string' && slug !== '')
    .slice(0, 12);
  state.previewSlug = state.lessonSlugs[0] ?? '';

  const assessmentList = await must(account, '/api/assessments');
  state.assessmentIds = assessmentList
    .map((assessment) => assessment.id)
    .filter((id) => typeof id === 'number')
    .slice(0, 20);

  const examList = await must(account, '/api/exams');
  state.examIds = examList
    .map((exam) => exam.id)
    .filter((id) => typeof id === 'number')
    .slice(0, 10);

  if (WRITE) {
    const completed = await must(account, '/api/student/completed-lessons');
    const completedSlugs = new Set(
      completed
        .map((item) => item.lesson?.slug)
        .filter((slug) => typeof slug === 'string'),
    );
    state.writeLessonSlugs = state.lessonSlugs.filter(
      (slug) => !completedSlugs.has(slug),
    );

    const fixture = examList.find(
      (exam) => exam.title === EXAM_TITLE && (exam.attempts_left ?? 1) > 0,
    );
    state.writeExamId = typeof fixture?.id === 'number' ? fixture.id : undefined;

    if (state.writeLessonSlugs.length === 0) {
      warnings.push('كل الدروس المكتشفة مكتملة مسبقًا — سيُستبعد سيناريو الكتابة');
    }
    if (state.writeExamId === undefined) {
      warnings.push(
        `لم يُعثر على «${EXAM_TITLE}» بمحاولات متاحة — سيُستبعد سيناريو كتابة الامتحان`,
      );
    }
  }

  if (state.lessonSlugs.length === 0) throw new Error('لا توجد دروس منشورة');
  if (state.assessmentIds.length === 0) {
    warnings.push('لا توجد تقييمات منشورة — سيُستبعد سيناريو الاختبارات');
  }
  if (state.examIds.length === 0) {
    warnings.push('لا توجد امتحانات منشورة — سيُقاس مسار القائمة الفارغة فقط');
  }
  if (!state.subjectSlug) {
    warnings.push('لا توجد مادة في شجرة الاستكشاف — سيُستبعد سيناريو التقدم');
  }

  return { state, warnings };
}

async function must(account, path) {
  const response = await account.get(path);
  if (response.status !== 200) {
    throw new Error(`فشل الاكتشاف ${path} HTTP ${response.status}`);
  }
  const data = response.body?.data;
  if (!Array.isArray(data)) {
    throw new Error(`استجابة غير متوقعة من ${path}`);
  }
  return data;
}

function availableScenarios(account, state, weights) {
  const available = new Set();
  for (const name of Object.keys(weights)) {
    if (name === 'visitor' && state.subjectSlug && state.previewSlug) available.add(name);
    else if (name === 'lessons' && state.lessonSlugs.length > 0) available.add(name);
    else if (name === 'assessments' && state.assessmentIds.length > 0) available.add(name);
    else if (name === 'exams') available.add(name);
    else if (name === 'progress' && state.subjectSlug) available.add(name);
    else if (name === 'learning' && state.writeLessonSlugs.length > 0) available.add(name);
    else if (name === 'examFlow' && state.writeExamId !== undefined) available.add(name);
    else if (name === 'ai' && account.aiToken && MODE !== 'api') available.add(name);
  }
  return available;
}

function pickScenario(weights, available) {
  const entries = Object.entries(weights).filter(([name]) => available.has(name));
  if (entries.length === 0) throw new Error('لا يوجد سيناريو صالح للتشغيل');
  const total = entries.reduce(
    (sum, [name, weight]) => sum + weight / (SCENARIOS[name].cost ?? 1),
    0,
  );
  let roll = Math.random() * total;
  for (const [name, weight] of entries) {
    roll -= weight / (SCENARIOS[name].cost ?? 1);
    if (roll <= 0) return name;
  }
  return entries[entries.length - 1][0];
}

function randomDelay() {
  return MIN_DELAY_MS + Math.floor(Math.random() * Math.max(1, MAX_DELAY_MS - MIN_DELAY_MS));
}

function aiBudgetLeft(limiter) {
  if (limiter.cap <= 0) return true;
  const now = Date.now();
  while (limiter.starts.length > 0 && now - limiter.starts[0] > 60_000) {
    limiter.starts.shift();
  }
  return limiter.starts.length < limiter.cap;
}

async function lane({
  index,
  account,
  state,
  weights,
  available,
  deadline,
  buckets,
  aiLimiter,
  counters,
}) {
  const context = {
    account,
    state,
    lane: index,
    counters,
    aiThreadId: undefined,
    async ensureAiThread(laneIndex) {
      if (context.aiThreadId !== undefined) return context.aiThreadId;
      const created = await account.aiPost('/api/threads', {});
      if (created.status >= 300 || created.body?.id === undefined) {
        throw new Error(`فشل إنشاء المحادثة HTTP ${created.status}`);
      }
      context.aiThreadId = created.body.id;
      return context.aiThreadId;
    },
    async record(scenario, call) {
      try {
        const response = await call();
        if (response.status >= 200 && response.status < 300) {
          buckets[scenario].samples.push(response.ms);
        } else {
          buckets[scenario].errors.push({
            lane: laneIndexSafe(context),
            status: response.status,
            message: String(response.body?.message ?? ''),
          });
        }
        return response;
      } catch (error) {
        buckets[scenario].errors.push({
          lane: laneIndexSafe(context),
          status: 0,
          message: String(error),
        });
        return null;
      }
    },
  };

  while (Date.now() < deadline) {
    const allowed = new Set(available);
    if (allowed.has('ai') && !aiBudgetLeft(aiLimiter)) {
      allowed.delete('ai');
    }
    const scenario = pickScenario(weights, allowed);
    if (scenario === 'ai') aiLimiter.starts.push(Date.now());
    try {
      await SCENARIOS[scenario].run(context);
    } catch (error) {
      buckets[scenario].errors.push({
        lane: index,
        status: 0,
        message: String(error),
      });
    }
    await sleep(randomDelay());
  }
}

function laneIndexSafe(context) {
  return context.lane;
}

export async function run() {
  const startedAt = new Date();
  const deadline = Date.now() + DURATION_S * 1000;
  const lanes = USERS * THREADS_PER_USER;
  const weights =
    MODE === 'ai'
      ? WEIGHTS.ai
      : WRITE
        ? WRITE_WEIGHTS
        : (WEIGHTS[MODE] ?? WEIGHTS.full);
  const buckets = Object.fromEntries(
    Object.keys(weights).map((name) => [name, emptyBucket()]),
  );

  console.log(
    `حمل المنصة [${MODE}${WRITE ? '+كتابة' : ''}]: ${USERS} مستخدمًا × ${THREADS_PER_USER} = ${lanes} مسارًا، ${DURATION_S} ثانية`,
  );

  const login = await loginAccount({
    backend: BACKEND,
    origin: ORIGIN,
    email: EMAIL,
    password: PASSWORD,
    aiHost: AI_HOST,
  });
  const account = new Account({
    backend: BACKEND,
    origin: ORIGIN,
    aiHost: AI_HOST,
    cookie: login.cookie,
    aiToken: login.aiToken,
  });

  let state = {
    stageKey: '',
    gradeKey: '',
    semesterKey: '',
    subjectSlug: '',
    previewSlug: '',
    lessonSlugs: [],
    assessmentIds: [],
    examIds: [],
    writeLessonSlugs: [],
    writeExamId: undefined,
  };
  let warnings = [];

  if (MODE !== 'ai') {
    const discovery = await discover(account);
    state = discovery.state;
    warnings = discovery.warnings;
    console.log(
      `الاكتشاف: ${state.lessonSlugs.length} درسًا، ${state.assessmentIds.length} تقييمًا، ${state.examIds.length} امتحانًا`,
    );
    if (WRITE) {
      console.log(
        `الكتابة: ${state.writeLessonSlugs.length} درسًا غير مكتمل، امتحان ${state.writeExamId ?? '—'}`,
      );
    }
    if (warnings.length > 0) for (const warning of warnings) console.warn(`تنبيه: ${warning}`);
  }
  if (MODE !== 'api' && !account.aiToken) {
    warnings.push(`تعذّر إصدار تذكرة AI (HTTP ${login.aiTicketStatus}) — سيُستبعد سيناريو المساعد`);
  }

  const available = availableScenarios(account, state, weights);
  console.log(`السيناريوهات المتاحة: ${[...available].join(', ')}`);
  if (available.has('ai') && AI_MAX_PER_MIN > 0) {
    console.log(`سقف المساعد في هذا التشغيل: ${AI_MAX_PER_MIN} طلبًا/دقيقة`);
  }

  const aiLimiter = { cap: AI_MAX_PER_MIN, starts: [] };
  const counters = { examBusy: 0 };

  await Promise.all(
    Array.from({ length: lanes }, (_, index) =>
      lane({
        index,
        account,
        state,
        weights,
        available,
        deadline,
        buckets,
        aiLimiter,
        counters,
      }),
    ),
  );

  let metrics = null;
  try {
    const snapshot = await account.aiGet('/api/agent/metrics');
    metrics = snapshot.status === 200 ? snapshot.body : null;
  } catch {
    metrics = null;
  }

  const elapsed = (Date.now() - startedAt.getTime()) / 1000;
  const scenarios = buildScenarios(buckets);
  const allSamples = Object.values(buckets).flatMap((bucket) => bucket.samples);
  const allErrors = Object.values(buckets).flatMap((bucket) => bucket.errors);
  const report = {
    startedAt: startedAt.toISOString(),
    mode: MODE,
    write: WRITE,
    users: USERS,
    accounts: 1,
    threadsPerUser: THREADS_PER_USER,
    concurrentThreads: lanes,
    durationS: DURATION_S,
    elapsedS: Number(elapsed.toFixed(1)),
    requests: allSamples.length + allErrors.length,
    successfulRequests: allSamples.length,
    rps: Number((allSamples.length / elapsed).toFixed(2)),
    errorsByStatus: countByStatus(allErrors),
    latencyMs: latencyOf(allSamples),
    scenarios,
    errors: allErrors.slice(0, 50),
    discovery: {
      lessons: state.lessonSlugs.length,
      assessments: state.assessmentIds.length,
      exams: state.examIds.length,
      writeLessons: state.writeLessonSlugs.length,
      writeExamId: state.writeExamId ?? null,
    },
    examBusySkips: counters.examBusy,
    aiMaxPerMin: AI_MAX_PER_MIN,
    warnings,
    serverMetrics: metrics,
  };

  writeFileSync(ARTIFACT, JSON.stringify(report, null, 2), 'utf8');
  console.log(JSON.stringify(report, null, 2));
  console.log(`\nالتقرير: ${ARTIFACT}`);
}

const isMain =
  process.argv[1] !== undefined &&
  import.meta.url === pathToFileURL(process.argv[1]).href;

if (isMain) {
  run().catch((error) => {
    console.error('فشل اختبار الحمل:', error);
    process.exitCode = 1;
  });
}
