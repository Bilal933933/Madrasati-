# albayan-ai-tutor

خدمة المساعد الذكي لمنصة **مدرستي** — NestJS + PostgreSQL، مع مشغّل وكيل DSH
في الإصدار الثالث.

## التشغيل

```bash
npm install
cp .env.example .env      # املأ DATABASE_URL والأسرار
npm run start:dev         # تطوير
npm run build && npm run start:prod
```

المتغيرات الأساسية موثّقة في `.env.example`. لا تُكتب الأسرار في الملفات:
استخدم متغيرات البيئة أو `{env:NAME}`.

## البنية

```
src/
  app.module.ts        جذر التركيب: Logger/Config/Throttler/Prisma/Auth + V3Module
  main.ts              الإقلاع، Helmet، CORS، إغلاق لطيف
  shared/              النواة المشتركة: المعرفة (RAG)، سياق الطالب، المحادثات، المصادقة
  v3/                  الحزمة الفعّالة — وكيل DSH
    agent/
      agent-chat.gateway.ts       Socket.IO (namespace: agent)
      agent-runtime.controller.ts REST للمشغّل
      agent-chat.service.ts       حالة الاستخدام الموحّدة (ملكية/حفظ/دور)
      agent-runtime.service.ts    التنسيق: الاعتماد، الإغلاق، المقاييس، الخمول
      turn-scheduler.ts           طابور الأدوار والسعة والحجز والمهلة
      turn-executor.ts            تنفيذ دور واحد: الجلسة، السياق، استدعاء DSH
      session-pool.ts             الجلسات الحيّة: الإنشاء، الإخلاء، LRU، الإيقاف
      runtime-settings.ts         قراءة متغيرات التشغيل والتحقق منها
      runtime-metrics.ts          العدّادات ولقطة المقاييس
      user-question-broker.ts     أسئلة النموذج المعلّقة
      dsh-session.ts              عملية DSH واحدة + JSON-RPC
      json-rpc-lines.ts           ناقل JSON-RPC على stdio
      agent-bridge.client.ts      حذف موقّع HMAC عبر الجسر
      session-id.ts               اشتقاق معرّف الجلسة من threadId
      prompt/                     تنسيق سياق الطالب والمنهج وتصنيف النية
    threads/           AgentThreadsService: إيقاف DSH ثم الجلسة ثم الصف
  v1/, v2/             إصداران سابقان محفوظان للمرجع، مستبعدان من البناء
```

- الحزمة الفعّالة مثبتة في `app.module.ts`؛ لا يوجد تبديل وقت التشغيل.
- قناة الواجهة: Socket.IO namespace باسم `agent`، ومسار REST: `POST /api/agent/threads/:id/prompt`.
- مقاييس مجمّعة (بلا بيانات شخصية): `GET /api/agent/metrics`.
- ملكية المحادثة تُفحص على الخادم قبل أي حفظ أو تشغيل، ومعرّف جلسة DSH يُشتق من `threadId`.
- الطلبات تتسلسل في طابور محدود: دور واحد لكل محادثة، سقف جلسات لكل طالب،
  ومهلة انتظار. عند SIGTERM تُرفض الطلبات الجديدة ويُمنح الجاري مهلة ثم تُغلق الجلسات (drain).

## التوسّع الأفقي

القرار والحدود موثّقة في `docs/scaling-decision.md`: نشر نسخة واحدة الآن، والتوسّع
الأفقي يحتاج توجيهًا لاصقًا (sticky) لكل محادثة أو مخزن جلسات مشتركًا.

## الأوامر

| الأمر | الوظيفة |
|---|---|
| `npm run start:dev` | تشغيل تطويري |
| `npm run build` | بناء إلى `dist` (يستبعد v1/v2 والمواصفات) |
| `npm test` | اختبارات Jest |
| `npm run test:live` | اختبار حي: دخول طالب، استرجاع، رد DSH، أخطاء (انظر `test/live/README.md`) |
| `npm run lint` | ESLint |
| `npx jest src/v3 --runInBand` | اختبارات الحزمة الفعّالة وحدها |

## متطلبات وكيل DSH

`AGENT_RUNTIME_ENABLED=true` مع `AGENT_DSH_BIN` و`AGENT_DSH_HOME` و`AGENT_WORK_ROOT`
ومزوّد النموذج. عند التعطيل يفشل الطلب بـ503 صراحةً بدل تشغيل عملية.
`AGENT_DSH_PERMISSION_MODE` (افتراضيًا `student`) يُمرَّر في `session/resume`
ويجب أن يطابق preset معرّفًا في بروفايل `madrasati` (read-only + never).

`AGENT_MODEL` هو الموديل الأساسي، و`AGENT_MODEL_FALLBACKS` سلسلة بدائل مفصولة
بفواصل. حصة Google المجانية تُحسب لكل مفتاح/مشروع ولكل موديل، لذلك تُقرأ المفاتيح
من `GEMINI_API_KEY` ثم `GEMINI_API_KEY_2..9` (أو `AGENT_GOOGLE_API_KEYS` صريحًا)،
وتُرتَّب المسارات موديلًا ثم مفتاحًا: تُستنفد كل مفاتيح الموديل الأساسي قبل الانتقال
إلى الموديل التالي. عند استنفاد حصة مسار (429 / RESOURCE_EXHAUSTED) أو تعذّر
تشغيل موديله تُوقَف الجلسة وتُستأنف على المسار التالي ثم يُعاد الدور نفسه؛
ويُحتفظ بمهلة تبريد لكل مسار حسب `retry in Xs` في رسالة المزوّد، فلا تعيد
الجلسات الجديدة تجربته قبل تعافيه. عند استنفاد السلسلة كلها يُعاد 502 كما كان.

المفتاح يُمرَّر لكل عملية DSH عبر `GOOGLE_API_KEY` في بيئتها. إن وُجد مفتاح محفوظ
بالاسم نفسه في `$DSH_HOME/.credentials.yaml` فهو يتقدّم على البيئة، فاحذف السطر
`GOOGLE_API_KEY` من قسم `refs` هناك إن أردت أن يعمل التوزيع على المفاتيح.
