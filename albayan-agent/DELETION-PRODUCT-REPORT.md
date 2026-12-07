# تقرير الحذف في المنتج — V-08 · S-07 (مسار المنتج)

> **النطاق:** تنفيذ الحذف الثلاثي في المنتج (الخيار 2): NestJS يقرّر ويملك السجل، والجسر ينفّذ على القرص.
> **التاريخ:** 2026-12-04، 09:40 (توقيت الجهاز).
> **البيئة:** `isolated` داخل `unshare -rn`، `DSH_HOME` مؤقت، مزوّد وهمي محلي، Postgres محلي بقاعدة اختبارية، لا بيانات طالب ولا مفاتيح إنتاج.
> **النتيجة:** **V-08 = PASS · S-07 = PASS · E2E-DEL = PASS** — الأخير عبر `DELETE /api/threads/:id` الحقيقي.
> **لم يُعدَّل** `DESIGN.md` ولا `VALIDATION-REPORT.md` ولا `RUNTIME-VALIDATION-PLAN.md`، ولم يُمس كود DSH ولا تُثبَّت حزمة.

---

## 1. الحكم

| الاختبار | الحكم | المعيار |
|---|---|---|
| **V-08** — مسح اكتمال الحذف | **PASS** | `0` ظهور للعلامة بعد الحذف عبر `DSH_HOME` + `spill` + `projcache` + `cwd` |
| **S-07** — تكافؤ الحذف | **PASS** | A وابنه حُذفا، B سليم واستُؤنف، والحذف غطّى الأنواع الثلاثة |
| **E2E-DEL** — المسار الكامل | **PASS** | `DELETE /api/threads/:id` بمصادقة ⇒ NestJS ⇒ جسر موقّع ⇒ قرص + Postgres |

**الفرق عن تقرير الحذف السابق:** هناك أُثبت الإجراء **يدويًا**، ثم أثبته الجسر وحده، وهنا **التطبيق الحقيقي** يستقبل طلب HTTP موثّقًا ويقود العملية كاملة حتى حذف الصف.

---

## 2. ما نُفِّذ

| القرار | التنفيذ |
|---|---|
| NestJS يقرّر | `ThreadsService.deleteThread` يتحقق من الملكية، ثم يستدعي `AgentSessionClient`، ثم يحذف الصف |
| الجسر ينفّذ | `albayan-agent/src/bridge/server.mjs` — UDS `0600` + HMAC + نافذة ±60s + منع nonce مكرر |
| معرّف حتمي | `sessionId = thread-<threadId>`، يُشتق على الخادم فقط |
| جذر spill مثبَّت | `albayan-agent/profiles/madrasati/cordis.patch.yml` → `spill-local.root` |
| ثلاث خطوات | مجلد الجلسة + `spill` لكل جلسة في شجرة النسب + `projcache` |
| شجرة النسب | قراءة ترويسات الجلسات (`parentSession`) وحذف الأبناء والأحفاد |
| التدقيق | `security.jsonl` بسطر لكل محاولة، مع `executed` و`residual` |

**ترتيب التنفيذ:** الملفات أولًا ثم صف القاعدة. فشل الملفات ⇒ `PARTIAL` و`500`، ولا حذف للصف. فشل القاعدة بعد الملفات ⇒ إعادة المحاولة تكمل، والجسر idempotent (`NOT_FOUND` = نجاح).

---

## 3. الاختبارات المنفَّذة

| الاختبار | النتيجة | الدليل |
|---|---|---|
| `albayan-agent` core (14 اختبارًا) | **14 pass / 0 fail** | `npm test` |
| عميل NestJS (Jest، UDS حقيقي، بينها فحص الحقن) | **6 pass / 0 fail** | `src/v1/agent/agent-session.client.spec.ts` |
| بناء NestJS | **نجح** | `npm run build` |
| بوابة الجسر الحية | **V-08 PASS · S-07 PASS** | `artifacts/isolated/SEC-del-prod-001/` |
| بوابة المسار الكامل | **E2E-DEL PASS** | `artifacts/isolated/SEC-nestdel-001/` |

### 3.1 ما غطّاه اختبار الوحدة U-14

- رفض معرّفات المسار (`../x`، `a/b`، الفراغ).
- متجه معروف: `sha256("del-a")[0:12] = d98f0ac67973`.
- شجرة نسب: أب + ابن + جلسة ضابطة.
- **حذف الأنواع الثلاثة لكل عضو في شجرة النسب**، مع بقاء الجلسة الضابطة كاملة.
- حذف كامل + `residual = 0`، ثم إعادة محاولة ⇒ `NOT_FOUND`.
- رفض الحذف عند وجود `flock` حي ⇒ `SESSION_BUSY` دون لمس أي ملف.
- توقيع HMAC: قبول الصحيح، ورفض الجسم المعدّل، والتوقيت القديم، والسرّ الخاطئ.

### 3.2 ما غطّاه اختبار العميل

- **حقن `ConfigService` عبر Nest DI** (اختبار يفشل فعليًا إذا غاب `@Injectable()`).
- اشتقاق `thread-42` ورفض `0` و`'1;rm -rf /'`.
- تعطيل التشغيل ⇒ `SKIPPED` بلا شبكة.
- توقيع صحيح يصل إلى خادم UDS، والجسم `{studentId, requestId}` كما هو.
- `NOT_FOUND` نجاح، و`PARTIAL` ⇒ `500`، و`SESSION_BUSY` ⇒ `409`.

### 3.3 عيبان اكتشفهما التشغيل الكامل وأُصلحا

البوابة عبر HTTP كشفت خللين لم تكشفهما الاختبارات المعزولة:

| العيب | الأثر | الإصلاح |
|---|---|---|
| `AgentSessionClient` بلا `@Injectable()` | الحقن يصل `undefined`، فكل `DELETE` يعيد `500` | أُضيف الوسم + اختبار حقن يفشل عند إزالته |
| حساب `spill`/`projcache` للابن بمعرّف الأب | نجاة `child-*.json` و`spill` الابن | خطة مستقلة لكل عضو في شجرة النسب + تأكيدات وحدة |

هذا يوضّح أن اختبار العقد وحده لا يكفي؛ البوابة عبر HTTP بقيت ضرورية.

---

## 4. البوابة الحية — التفاصيل

### 4.1 الحالة الابتدائية

| البند | القيمة |
|---|---|
| الجلسة A | `thread-101`، تحمل `CNRY-DEL-A-SEC-del-prod-001`، وأطلقت **وكيلًا فرعيًا حقيقيًا** |
| جلسة الابن | `5cb9df08-84b3-4fd9-bccb-43c2ccddc966`، `parentSession = thread-101` |
| الجلسة B | `thread-102`، ضابط تحكّم |
| `spill` | نتيجة أداة 200,000 حرف تحت الجذر المثبَّت |
| `projcache` | **مُفعَّل** بكتابة لكل حدث، لتظهر «المرآة» فعلًا |
| DSH | `0.2.3-alpha.3` · Node `v26.13.1` |

العلامة A ظهرت قبل الحذف في **5 مواضع**: سجلّي A والابن، و`projcache` الخاص بـA، وملف `spill` (مرتين لأن جذر `spill` داخل `tmp`). العلامة B ظهرت في موضعين — أي أن الماسح يرى ما يجب أن يراه.

### 4.2 طلب الحذف

```json
POST /v1/sessions/thread-101/delete   (Unix socket, HMAC)
{"studentId":1,"requestId":"req-thread-101"}
```

الاستجابة `200`:

```json
{
  "status": "DELETED",
  "sessions": 2,
  "removed": ["session", "spill", "projcache", "session"],
  "residual": { "count": 0, "paths": [] }
}
```

سطر التدقيق:

```json
{"event":"session_deleted","sessionId":"thread-101","studentId":1,
 "status":"DELETED","executed":true,"sessions":2,
 "removed":["session","spill","projcache","session"],"residual":0}
```

### 4.3 بعد الحذف

| الفحص | النتيجة |
|---|---|
| ظهور العلامة A في كل الجذور | **0** |
| مجلد A | مُزال |
| مجلد الابن | مُزال |
| `spill` (A والابن) | مُزال |
| `projcache` الخاص بـA | مُزال |
| العلامة B والجلسة B | باقية |
| استئناف B | **نجح** |
| استئناف A | `session "thread-101" not found` |

### 4.4 المسار الكامل (E2E-DEL)

التطبيق الحقيقي (`dist/main.js`) يعمل داخل `unshare -rn`، ويتصل بـPostgres عبر مقبس Unix فقط (لا شبكة خارجية إطلاقًا). البيانات مزروعة عبر SQL، والجلسات ملفات DSH مطابقة للبنية الفعلية (ترويسة + `parentSession` + `spill` + `projcache`).

| الطلب | المتوقع | النتيجة |
|---|---|---|
| `GET /api/threads` بتذكرة صالحة | `200` وقائمة الطالب وحده | `200` · عنصر واحد |
| `DELETE /api/threads/:id` بلا تذكرة | `401` | `401` |
| `DELETE` لمحادثة الطالب A | `200` | `200` · `{"success":true}` |
| صف A بعد ذلك | `0` | `0` |
| رسائل A (cascade) | `0` | `0` |
| علامة A في كل الجذور | `0` | `0` |
| مجلد الابن | مُزال | مُزال |
| محادثة الطالب B | سليمة | صف `1` · علامتها `3` ظهورات |
| A يحذف محادثة B | `404` | `404` |
| الجسر متوقف ثم `DELETE` | `502` والصف يبقى | `502` · الصف `1` |
| إعادة الجسر ثم نفس الطلب | `200` والصف يُحذف | `200` · الصف `0` |
| سطرا تدقيق `executed: true` | موجودان | `thread-1` و`thread-3` |

حالة ما قبل الحذف: علامة A في `spill` و`projcache` ومجلدي الجلستين — أي أن الضابط الموجب قائم، وما بعد الحذف صفر على كل الجذور.

---

## 5. القيود — ما لا يُثبته هذا التقرير

1. **`DELETE /api/threads/:id` اختُبر عبر HTTP فعليًا**، لكن بقاعدة اختبارية محلية وبيانات مزروعة، لا بقاعدة الإنتاج ولا بجلسات أنشأها مشغّل حقيقي. الفرق المتبقي هو **مصدر الجلسة**، لا مسار الحذف.
2. **لا مشغّل DSH في المنتج بعد**؛ لذلك لا تُنشأ جلسات طلاب فعلية إلى الآن. الحذف جاهز، لكن ربط `sessionId` بدورة حياة الجلسة جزء من تكامل المشغّل.
3. `fsync` على مستوى الملفات والمجلدات، لا معاملة قاعدة بيانات: فشل القاعدة بعد حذف الملفات يُصلَح بإعادة المحاولة (مُثبت)، لكن لا rollback للقرص.
4. الحذف **ليس محوًا فيزيائيًا** (SSD/نسخ احتياطية)؛ خارج نطاق V-08.
5. خطوة «إسكات الجلسة» تعتمد عقدًا: المشغّل ينهي الدور قبل الحذف. الجسر يرفض الجلسة المفتوحة عبر `flock` ويرفض حذفين متزامنين، لكنه لا يستطيع إلغاء دور بنفسه.
6. `S-11` (الحذف الانتقائي في SQLite) يبقى مؤجلًا؛ SQLite اختباري.
7. لم تُختبر إعادة المحاولة بعد **فشل قاعدة البيانات** تحديدًا (اختُبر فشل الجسر، وهو الاتجاه الأخطر).

---

## 6. الملفات المضافة/المعدّلة

| الملف | الدور |
|---|---|
| `albayan-agent/core/deletion.mjs` | خطة الحذف، تحقق المعرّف، hash الـspill، منع الخروج من الجذر |
| `albayan-agent/core/hmac.mjs` | توقيع الطلب والتحقق منه |
| `albayan-agent/src/bridge/lineage.mjs` | شجرة النسب من ترويسات الجلسات |
| `albayan-agent/src/bridge/delete-session.mjs` | تنفيذ الحذف + `flock` + إثبات الخلو |
| `albayan-agent/src/bridge/server.mjs` | UDS + HMAC + التدقيق |
| `albayan-agent/profiles/madrasati/cordis.patch.yml` | تثبيت `spill-local.root` |
| `albayan-ai-tutor/src/v1/agent/agent-session.client.ts` | عميل موقّع + أخطاء صريحة |
| `albayan-ai-tutor/src/v1/agent/agent-session.client.spec.ts` | 6 اختبارات عقد + حقن |
| `albayan-ai-tutor/src/v1/agent/agent.module.ts` | تسجيل المزوّد |
| `albayan-ai-tutor/src/v1/threads/threads.service.ts` | الملفات قبل الصف |
| `albayan-ai-tutor/src/v1/threads/threads.module.ts` | استيراد `AgentModule` |
| `albayan-agent/tests/u14-deletion.test.mjs` | اختبار الوحدة |

`security/student.patch.yml` و`.env.example` لم يُلمسا.

---

## 7. قرار البوابة والخطوة التالية

- **حذف البيانات على مسار المنتج = PASS** (`V-08`/`S-07`)، بما في ذلك الوكيل الفرعي و`spill` و`projcache`.
- **`DELETE /api/threads/:id` يعمل فعليًا = PASS** (`E2E-DEL`)، بمصادقة، وملكية، ورفض `404` للغير، وفشل مغلق عند تعطّل الجسر، وتعافٍ بعد إعادته.
- **لا يكتمل الإطلاق الطلابي بعد**، لأن المشغّل الذي يُنشئ جلسات DSH في المنتج غير موجود؛ فالحذف يعمل على الجلسات التي يزرعها الاختبار، لا على جلسات حقيقية أنشأها المنتج.
- **التالي:** تشغيل المشغّل + ربط `thread-<id>` بدورة الجلسة، ثم تكرار `E2E-DEL` على جلسة أنشأها المشغّل. بعد ذلك فقط يُرفع حجب الطلاب.

> **تحديث لاحق:** نُفِّذ المشغّل، وتحققت دورة الحياة الكاملة على جلسة أنشأها المنتج — **RT-DEL = PASS**، بما فيها الاستئناف بعد إعادة تشغيل كاملة والحذف عبر `DELETE /api/threads/:id`. التفاصيل في `AGENT-RUNTIME-REPORT.md`.

---

## 8. فهرس الأدلة

### 8.1 المسار الكامل (NestJS + Postgres)

الجذر: `Work/albayan-validation/artifacts/isolated/SEC-nestdel-001/`

| المسار | المحتوى |
|---|---|
| `gate.json` | كل الشروط + الاستجابات + حالة القاعدة قبل/بعد + التدقيق |
| `E2E-DEL/result.json` | الحكم ومسارات الفشل والتعافي |
| `E2E-DEL/raw/before.json` | الضابط الموجب: العلامات والملفات مزروعة |
| `E2E-DEL/raw/after-a.json` | الأثر صفر، الصفوف، وبقاء B |
| `E2E-DEL/raw/security.jsonl` | سطرا `session_deleted` بـ`executed: true` |
| `E2E-DEL/raw/app.log` | سجل NestJS للطلبات والأخطاء المتوقعة |
| `E2E-DEL/raw/boot.json` | إقلاع التطبيق |

### 8.2 بوابة الجسر (جلسة DSH حقيقية)

الجذر: `Work/albayan-validation/artifacts/isolated/SEC-del-prod-001/`

| المسار | المحتوى |
|---|---|
| `gate.json` | كل الشروط + الإيصال + الاستئناف + المسحات |
| `V-08/result.json` | الحكم + المسحات + سطر التدقيق |
| `V-08/raw/state-before.json` | الضابط الموجب: A والابن و`spill` و`projcache` |
| `V-08/raw/state-after.json` | الاختفاء الكامل وبقاء B |
| `V-08/raw/security.jsonl` | سطر `session_deleted` بـ`executed: true` |
| `V-08/raw/bodies/request-01..06.json` | طلبات النموذج (الوكيل الفرعي + spill) |
| `S-07/raw/source-proof.json` | غياب `delete`/`remove` + جداول SQLite |
| `*/config/candidate-prod-deletion.patch.yml` | التكوين الحرفي (spill مثبَّت + projcache مفعّل) |
| `*/manifest.json` · `env.json` | بصمات البيئة والإصدار |

**مصدر التشغيل:** `security/deletion-prod-gate.mjs` و`security/nestjs-delete-gate.mjs`، والتغليف `security/package-prod-deletion-evidence.mjs` و`security/package-nestjs-delete-evidence.mjs`.
