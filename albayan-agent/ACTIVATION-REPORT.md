# تقرير التفعيل والاختبار الحي (Activation & Live Test)

التاريخ: 2026-12-04
النطاق: تشغيل مسار `agent` الحقيقي داخل الواجهة، ثم سؤال واحد بنموذج حقيقي عبر متصفح فعلي.

## النتيجة العامة: PASS

| # | البند | الحالة | الدليل |
|---|-------|--------|--------|
| A1 | تشغيل الجسر (bridge) على مقبس Unix موقّع | PASS | `{"type":"ready","socketPath":"/tmp/opencode/albayan-agent-trial.sock"}` |
| A2 | تشغيل خدمة NestJS مع `AGENT_RUNTIME_ENABLED=true` | PASS | `ss` يظهر `*:3001`، وسجل الخدمة يسرد مسار `/api/agent/threads/:threadId/prompt` |
| A3 | توجيه الواجهة إلى النطاق `agent` | PASS | `albayan-frontend/.env.local`: `NEXT_PUBLIC_AI_SOCKET_URL=http://localhost:3001/agent`، وسجل Next يعلن تحميل `.env.local` |
| A4 | تسجيل دخول طالب عبر المتصفح الفعلي | PASS | جلسة `browse` انتقلت من `/login` إلى `/home` ببيانات الطالب التجريبي |
| A5 | إرسال سؤال حقيقي من واجهة الدردشة | PASS | لقطة الشاشة تعرض سؤال الطالب ورد المعلم داخل `/ai-tutor/4` |
| A6 | بث الرد عبر Socket.IO (نطاق `agent`) | PASS | سجل الخدمة: `Agent received a question {userId:7, threadId:4}` ثم `Agent answered {durationMs:4055, answerLength:101, resumed:false}` |
| A7 | حفظ السؤال والرد في القاعدة | PASS | `chat_messages` للجلسة 4: صف `USER` ثم صف `ASSISTANT` بنفس نص الرد المعروض |
| A8 | مؤشر الاتصال في الواجهة | PASS | الواجهة تعرض «متصل» بنقطة خضراء أسفل الشريط الجانبي |

## نص الدور الحقيقي

- السؤال (من الواجهة): «اشرح لي الجملة الاسمية في جملة واحدة قصيرة.»
- الرد (من القاعدة، مطابق لما عُرض): «الجملة الاسمية هي الجملة التي تبدأ باسم، وتتكون من ركنين أساسيين هما المبتدأ والخبر لتفيد معنى تاماً.»
- الزمن: 4.1 ثانية، بث على حدث واحد (الأدوات معطّلة ⇒ رسالة مساعد واحدة).

## تغييرات نُفّذت في هذه الخطوة

| الملف | التغيير | السبب |
|-------|---------|-------|
| `albayan-frontend/features/ai-tutor/services/aiApi.ts` | اشتقاق `AI_BASE_URL` يجرّد `/chat` أو `/agent` | كان يجرّد `/chat` فقط؛ مع `/agent` صارت طلبات REST تذهب إلى `http://localhost:3001/agent/api/threads` ⇒ 404 ⇒ إعادة توجيه إلى `/home` |
| `albayan-ai-tutor/src/v1/agent/dsh-session.ts` | تمرير `GOOGLE_API_KEY` إلى بيئة DSH | مفتاح المزوّد البديل للاختبار |
| `albayan-ai-tutor/src/v1/agent/agent-runtime.service.ts` | قراءة `AGENT_GOOGLE_API_KEY` / `GOOGLE_API_KEY` | نفس السبب |
| `albayan-ai-tutor/.env` | `AGENT_*` + `AGENT_MODEL_PROVIDER=google` + `AGENT_MODEL=gemini-3.6-flash` | تشغيل مؤقت بمفتاح Gemini الموجود (بقرار المستخدم) |
| `albayan-frontend/.env.local` | `NEXT_PUBLIC_AI_SOCKET_URL=…/agent` | التوجيه إلى النطاق الجديد محليًا فقط |

## انحرافات وحدود يجب مراجعتها

1. **المزوّد:** التشغيل الحالي على `google/gemini-3.5-flash-lite` (بقرار المستخدم) لا `deepseek-official`، لأن مفتاح DeepSeek غير متوفر.
2. **بيانات تجريبية في قاعدة التطوير `albayan`:** المستخدم `7` (`agent-trial@local.test`) والجلسات `1–4` ورسائلها. أُبلغ بها ولم تُحذف.
3. **الخدمات تعمل الآن:** الجسر، NestJS `:3001`، Laravel `:8001`، Next `:3000`. إيقافها يدوي عند الحاجة.
4. **حدود سابقة قائمة:** لا عزل على مستوى نظام التشغيل، `DSH_HOME` مشترك، لا حدّ معدّل على قناة WS، لا استئناف/إلغاء أثناء البث، ومسار HTTP للإرسال ما زال بلا حفظ.

## ما تم التحقق منه بعد التعديل
- ملفات المصادقة أُعيدت إلى أصلها: `git diff --exit-code src/v1/auth/` نظيف (أُزيلت سجلات التصحيح المؤقتة).
- صفحة `/ai-tutor` بُنيت وخدمت من Next دون أخطاء (`GET /ai-tutor 200`).

## جولة الإصلاحين (فشل الدور + التسخين المسبق)

| # | البند | الحالة | الدليل |
|---|-------|--------|--------|
| B1 | خطأ الدور لم يعد يُحفظ كرد فارغ | PASS | نموذج مغلوط `gemini-9.9-flash` ⇒ حدث `error` بالرمز `AI_UPSTREAM` والحالة 502، ولا `response-complete`، وفي القاعدة صف `USER` فقط بلا `ASSISTANT` |
| B2 | رسالة الخطأ الحقيقية تبقى في السجل | PASS | `session thread-16 failed: pi-ai provider "google" has no configured model "gemini-9.9-flash"` |
| B3 | تسخين الجلسة عند إنشاء المحادثة | PASS | السجل: `session thread-15 warmed`، وعملية DSH قائمة قبل أول سؤال، وأول حدث بعد الإرسال بـ50ms |
| B4 | فشل التسخين لا يُفشل إنشاء المحادثة | PASS | `warm-up for thread-16 failed` ثم نجح السؤال بخطأ صريح 502 بدل تعليق |
| B5 | بناء واختبارات | PASS | `npm run build` ناجح، و**34/34** في `src/v1/agent` + `src/v1/threads` (كانت 26) |

### التغييرات

| الملف | التغيير |
|-------|---------|
| `src/v1/agent/dsh-session.ts` | `turnFailureOf`، رفض الرد الفارغ، `warm()` |
| `src/v1/agent/agent-runtime.service.ts` | `RuntimeSettings`، `createEntry`، `warm(threadId)` |
| `src/v1/threads/threads.service.ts` | تسخين خلفي بعد إنشاء المحادثة |

### ملاحظة قياس

لا يزال زمن النموذج هو المتغيّر: في هذه الجولة تراوح رد `gemini-3.5-flash-lite` بين **2.0s و30.5s** لنفس نوع السؤال. التسخين أزال زمن الإقلاع فقط (~1.5s)، ولم يحسّن زمن المزوّد.

## جولة العودة إلى الإقلاع الكسول (إلغاء التسخين عند الإنشاء)

قرار المستخدم: الزائر العابر يفتح `/ai-tutor` كثيرًا بلا سؤال، فلا تُحتجز له عملية. أُلغي التسخين عند إنشاء المحادثة، وعاد الإقلاع إلى أول رسالة فقط.

| # | البند | الحالة | الدليل |
|---|-------|--------|--------|
| B6 | إنشاء المحادثة لا يشغّل عملية DSH | PASS | `POST /api/threads` ⇒ thread 20، وبعد ثانيتين: `dsh processes for thread-20: 0` |
| B7 | أول رسالة تشغّل العملية وتجيب | PASS | بعد السؤال: `dsh after first message: 1`، ورد `"تم"`، وحُفظ الدور |
| B8 | البناء والاختبارات بعد الإزالة | PASS | `npm run build` ناجح، و**31/31** في `src/v1/agent` + `src/v1/threads` (حُذفت اختبارات التسخين الثلاثة) |

### التغييرات (عكس الجولة السابقة)

| الملف | التغيير |
|-------|---------|
| `src/v1/threads/threads.service.ts` | حُذف استدعاء `agentRuntime.warm()` بعد الإنشاء |
| `src/v1/agent/agent-runtime.service.ts` | حُذف `warm(threadId)` وأُبقي `createEntry` و`RuntimeSettings` |
| `src/v1/agent/dsh-session.ts` | حُذف `warm()` من `DshSession` وأُبقي `turnFailureOf` ورفض الرد الفارغ |

الأثر: أول رسالة في محادثة جديدة تدفع ~1.5s إقلاع مرة واحدة؛ المقابل أن الزائر الذي يفتح الصفحة ولا يسأل لا يستهلك رامًا. إصلاح B1/B2 (منع الرد الفارغ عند الفشل) باقٍ كما هو.

## نقل الوكيل إلى `v3` (فصل عن `v1`)

قرار المستخدم: `albayan-ai-tutor/src/v1` يعود كما كان، وكود الوكيل كله في `src/v3`.

| # | البند | الحالة | الدليل |
|---|-------|--------|--------|
| R1 | `v1` خالٍ من كود الوكيل | PASS | `git status src/v1` يُظهر لا تعديل؛ `grep agentRuntime src/v1/threads/` بلا نتائج |
| R2 | كود الوكيل في `src/v3/` | PASS | `src/v3/agent/` (14 ملفًا) + `v3.module.ts` + `threads/agent-threads.{module,service}.ts` |
| R3 | الإصدارات الثلاثة تُقلع | PASS | `chat` و`smart-assistant` و`agent`: `Nest application successfully started`، صفر أخطاء DI |
| R4 | المسارات كما هي | PASS | `POST /api/agent/threads/:id/prompt`، `GET/DELETE /api/threads/:id` مُسجّلة (401 بلا تذكرة) |
| R5 | الحذف ما زال يوقف الجلسة ويحذف الملفات | PASS | thread 21: رد `"جاهز"`، ثم `DELETE 200`، الصف محذوف، مجلد الجلسة **فارغ (0 بايت)**، وعمليات DSH له = 0 |
| R6 | البناء والاختبارات | PASS | `npm run build` ناجح، **31/31** لـ`src/v3` + `src/v1/threads` |

### البنية الجديدة

| الملف | الدور |
|-------|-------|
| `src/v3/v3.module.ts` | حزمة الإصدار الثالث: البنية المشتركة من `v1` + `AgentModule` + `AgentThreadsModule` + البوّابة والمتحكم |
| `src/v3/agent/` | كود الوكيل كما هو، مع تعديل مسارات الاستيراد إلى `../../v1/` |
| `src/v3/threads/agent-threads.module.ts` | نفس متحكمات `v1` وتخدماتها، مع تقديم `ThreadsService` عبر الصف الفرعي |
| `src/v3/threads/agent-threads.service.ts` | `AgentThreadsService extends ThreadsService`: إسكات DSH وحذف الملفات قبل حذف الصف، بعد فحص الملكية |
| `src/app.module.ts` | مفتاح ثالث: `ACTIVE_ASSISTANT=agent/v3/dsh` → `V3Module` |

`ACTIVE_ASSISTANT=agent` في `.env`. لم يُحذف أي ملف من `v1`، ولم يبقَ فيه أي سطر يخصّ الوكيل. تقارير المراحل السابقة تحتفظ بمسارات `v1/agent` كما كانت وقت كتابتها.
