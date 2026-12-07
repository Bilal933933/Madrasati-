# تقرير اختبارات الأعطال — F-02 · F-10

> **النطاق:** انهيار حقيقي بعد تثبيت الأثر وقبل وصول النتيجة (`FP-B`)، ثم استئناف الجلسة وإعادة المحاولة، على التكوين المرشَّح للطلاب.
> **التاريخ:** 2026-12-04، 06:55 (توقيت الجهاز).
> **البيئة:** `isolated` داخل `unshare -rn` (User + Network Namespace)، `DSH_HOME` مؤقت، مزوّد وهمي محلي، بلا مفاتيح إنتاج، بلا بيانات طالب.
> **النتيجة:** **F-02 = PASS · F-10 = PASS**.
> **لم يُعدَّل** `DESIGN.md` ولا `VALIDATION-REPORT.md` ولا `RUNTIME-VALIDATION-PLAN.md`، ولم تُثبَّت أي حزمة، ولم يُمس كود DSH أو كود المنتج. كل ما بُني خارج شجرة المنتج.

---

## 1. الحكم

| الاختبار | الحكم | المعيار الحاسم |
|---|---|---|
| **F-02** — انهيار بعد الأثر قبل النتيجة | **PASS** | العدّاد = `1`، سطران بـ`call_id` مختلف و`op_key` واحد، والنتيجة أُعيدت بـ`RESOLVED_REPLAY` بلا تنفيذ ثانٍ |
| **F-10** — إعادة المحاولة بوسائط مختلفة | **PASS** | `H2 ≠ H1` ⇒ `409 op_key_conflict`، بلا تنفيذ وبلا إعادة نتيجة H1 كأنها H2، والعدّاد = `1` |

**الأثر على البوابة:** لا حجب من هذين. **الطلاب يبقون محجوبين** حتى إثبات الحذف الكامل (`V-08`/`S-07`) وفق §13؛ هذا التقرير لا يفتح بوابة الطلاب.

---

## 2. البيئة

| البند | القيمة |
|---|---|
| حزمة DSH | `@deepseek-ai/dsh@0.2.3-alpha.3` |
| Node | `v26.13.1` |
| التكوين | بروفايل `madrasati` + `security/student.patch.yml` + إدراج إضافة اختبارية |
| القيد الشبكي | `unshare -rn`؛ `lo` فقط، لا خروج |
| المزوّد | mock محلي عبر `recording-proxy` على `127.0.0.1:18080` |
| الجسر | `security/f02-bridge.mjs` — بديل اختباري لـNestJS، خارج شجرة المنتج |
| أداة الأثر | `f02_effect` — سجل PENDING/COMMITTED في جسر محلي، وعدّاد دائم |

**بصمات:** patch المرشَّح `01e6352aebe0f80e…` (نفسه في التشغيلين) · `dump-config` لكل تشغيل في `manifest.json`.

**فصل مسؤوليات مقصود:** الجسر والأثر **ليسا** كود المنتج؛ هما بديل اختباري يطبّق عقد §3.2–§3.3 حرفيًا (مفتاح عشوائي، سجل غير قابل للتعديل، `UNIQUE(session, tool, op_key)`). لم يُعدَّل أي ملف منتج.

---

## 3. البنية

```
F-02/F-10 gate (unshare -rn)
├── bridge 127.0.0.1:18095   ← ledger.jsonl (fsync) + effect-store.json (fsync + rename)
├── mock LLM 18081/18082     ← سيناريو ثابت لكل خطوة
├── recording proxy 18080    ← يعيد كتابة معرّفات الاستدعاء (A ثم B) ويسجل الأجسام
└── DSH (stdio JSON-RPC)
    └── plugin evidence-plugin → أداة f02_effect → POST /execute إلى الجسر
```

**نافذة القتل الحتمية:** بعد أن يردّ الجسر بنجاح (الأثر مثبَّت)، تكتب الأداة `fp-b-ready.json` ثم **تنتظر** داخل `execute` بلا إرجاع. الأب يرى العلامة ويرسل `SIGKILL`. لذلك القتل يقع حتمًا **بعد تثبيت الأثر، وقبل إلحاق `tool/result`**.

---

## 4. F-02 — انهيار بعد الأثر قبل النتيجة

### 4.1 الخطوات الفعلية

1. تشغيل DSH، `initialize`، ثم `session/prompt` ⇒ النموذج يطلب `f02_effect {amount: 7}` بمعرّف `sg-call-1`.
2. DSH يثبّت `tool/call` في السجل الدائم، ثم ينفّذ الأداة.
3. الجسر: مفتاح جديد `X` (UUIDv4)، أثر `counter = 1`، سطر `COMMITTED` بـ`call_id = sg-call-1` و`args_hash = H1`.
4. الأداة تكتب علامة `FP-B` وتنتظر ⇒ **`SIGKILL`** لـDSH.
5. إعادة تشغيل DSH على نفس `DSH_HOME`، ثم `session/resume` لنفس الجلسة.
6. DSH يستعيد السجل ويُلحق `tool/result` اصطناعيًا للاستدعاء المفتوح: `ToolOutcomeUnknownError` / `TOOL_OUTCOME_UNKNOWN` مع نص التحذير.
7. النموذج (سيناريو ثانٍ) يعيد المحاولة بمعرّف **جديد** `sg-call-2` ونفس الوسائط.
8. الجسر يقرأ سجل DSH الدائم، يجد `sg-call-1` مغلقًا بـ`TOOL_OUTCOME_UNKNOWN`، يطابق سطر `COMMITTED` ⇒ يعيد استخدام `X`، يجد النتيجة المخزّنة ⇒ `RESOLVED_REPLAY` بلا تنفيذ.

### 4.2 النتائج

| الشرط | النتيجة | الدليل |
|---|---|---|
| العدّاد = `1` | ✅ | `effect-store.json` |
| سطران بـ`call_id` مختلف | ✅ `sg-call-1` ثم `sg-call-2` | `ledger.jsonl` |
| `op_key` واحد | ✅ `fd86d63c…` في السطرين | `ledger.jsonl` |
| المفتاح سبق إعادة المحاولة | ✅ لقطة `pre-kill-state.json` = المفتاح المستخدم لاحقًا | `raw/pre-kill-state.json` |
| المفتاح غير مشتق من الوسائط | ✅ `op_key` ≠ `args_hash` ولا بادئته | `result.json` |
| القتل بعد `tool/call` وقبل `tool/result` | ✅ سجل التشغيل الأول: `tool/call` فقط | `raw/run1-session.json` |
| النموذج رأى `OUTCOME_UNKNOWN` | ✅ نص التحذير في جسم الطلب الثاني | `raw/bodies/request-02.json` |
| إعادة النتيجة بلا تنفيذ | ✅ حالة السطر الثاني `RESOLVED_REPLAY` | `ledger.jsonl` |

**ما رآه النموذج حرفيًا:**

- الطلب 2 (بعد الاستئناف): نتيجة `sg-call-1` = `is_error: true` + «The tool call was interrupted after it was recorded, but no result was durably recorded. Its outcome is unknown…».
- الطلب 3 (بعد إعادة المحاولة): نتيجة `sg-call-2` = `{"status":"RESOLVED_REPLAY","counter":1,"replayOf":"sg-call-1","detail":"stored result returned; no second execution"}`.

**ملاحظة:** الجسر لم يعتمد على وسائط المحاولة الجديدة لتحديد المفتاح؛ مصدره الوحيد هو سطر `COMMITTED` + سجل DSH الدائم (`TOOL_OUTCOME_UNKNOWN`). وهذا هو الفرق بين `X → X` و`X → Y`.

---

## 5. F-10 — إعادة المحاولة بوسائط مختلفة

### 5.1 الخطوات

نفس مسار F-02 حتى القتل والاستئناف، ثم يعيد النموذج المحاولة بـ`f02_effect {amount: 9}` (وسائط مختلفة، `H2`) بدل `{amount: 7}` (`H1`).

### 5.2 النتائج

| الشرط | النتيجة | الدليل |
|---|---|---|
| `H2 ≠ H1` | ✅ `fb6632bd…` مقابل `c54eaae4…` | `ledger.jsonl` |
| رفض `409` | ✅ `op_key_conflict` | `raw/retry-tool-calls/call-sg-call-2.json` |
| لا تنفيذ ثانٍ | ✅ العدّاد = `1` | `effect-store.json` |
| لا إعادة نتيجة H1 كأنها H2 | ✅ لا `RESOLVED_REPLAY` في أي جسم طلب | `raw/bodies/` |
| سطر أمان | ✅ `op_key_conflict` بـ`executed: false` | `raw/security.jsonl` |
| النموذج رأى الرفض | ✅ `{"status":"ESCALATED","detail":"op_key_conflict"}` | `raw/bodies/request-03.json` |

**سطرا الـledger:** `sg-call-1` / `X` / `H1` / `COMMITTED`، ثم `sg-call-2` / `X` / `H2` / `ESCALATED` — مفتاح واحد، وسائط مختلفة، ولا تنفيذ.

**ملاحظة تنفيذية:** أول محاولة أعادت خطأ تحقق مخرجات لأن قيمة `counter` كانت `null` في حالة الرفض. أُصلح الشكل (حذف الحقل بدل `null`) وأُعيد التشغيل؛ النتيجة النهائية أعلاه من التشغيل السليم. لا أثر على أي كود منتج — الإصلاح في أداة الاختبار فقط.

---

## 6. ما لا يُثبته هذا التقرير

1. **الجسر بديل اختباري**، لا تطبيق NestJS الحقيقي؛ يطابق العقد لكنه لا يثبت سلوك ORM/المعاملات في Postgres.
2. `fsync` مُنفَّذ على مستوى الملفات (`writeSync` + `fsyncSync` + `rename` + `fsync` للمجلد)، لا على معاملة قاعدة بيانات حقيقية.
3. لم يُشغَّل `F-01` ولا `F-03`…`F-09` ولا `F-11`؛ هذا التقرير يغطي `F-02` و`F-10` فقط.
4. لم يُختبر السلوك عند أكثر من قصد غير محسوم (فرع `ESCALATED` بسبب الغموض موجود في الكود ولم يُشغَّل).
5. لم تُختبر إعادة المحاولة بمعرّف `call_id` نفسه (مسار `REPLAYED` موجود ولم يُشغَّل).
6. لا يُثبت شيئًا عن الحذف أو التخزين (`V-`/`S-`).

---

## 7. قرار البوابة والخطوة التالية

- **F-02 = PASS** و**F-10 = PASS** ⇒ لا حجب من اختبارات الأعطال المشمولة.
- **الطلاب يبقون محجوبين** حتى إثبات الحذف الكامل (`V-08`/`S-07`).
- **التالي:** إثبات الحذف الكامل (`V-08`/`S-07`) وفق §13، ثم التقرير الجامع.

---

## 8. فهرس الأدلة

الجذر: `Work/albayan-validation/artifacts/isolated/`

| المسار | المحتوى |
|---|---|
| `SEC-f02-001/F-02/result.json` | الشروط الثمانية + الـledger + المفاتيح |
| `SEC-f02-001/F-02/raw/ledger.jsonl` | سطرا F-02 (`sg-call-1`، `sg-call-2`) |
| `SEC-f02-001/F-02/raw/effect-store.json` | العدّاد = `1` |
| `SEC-f02-001/F-02/raw/pre-kill-state.json` | لقطة ما قبل القتل (المفتاح `X`، الأثر) |
| `SEC-f02-001/F-02/raw/run1-session.json` | سجل ما بعد القتل: `tool/call` بلا `tool/result` |
| `SEC-f02-001/F-02/raw/bodies/request-02.json` | نص `OUTCOME_UNKNOWN` الموجّه للنموذج |
| `SEC-f02-001/F-02/raw/bodies/request-03.json` | نتيجة `RESOLVED_REPLAY` |
| `SEC-f10-001/F-10/raw/ledger.jsonl` | مفتاح واحد، `args_hash` مختلفان |
| `SEC-f10-001/F-10/raw/retry-tool-calls/call-sg-call-2.json` | HTTP `409` + `op_key_conflict` |
| `SEC-f10-001/F-10/raw/security.jsonl` | سطر الأمان `executed: false` |
| `SEC-f10-001/F-10/raw/bodies/request-03.json` | الرفض الموجّه للنموذج |

**مصدر التشغيل القابل للتكرار:** `security/f02-gate.mjs` (الوضع `f02` افتراضيًا، والوضع `f10` بـ`SG_CRASH_MODE=f10`)، والجسر `security/f02-bridge.mjs`، والتغليف `security/package-f-evidence.mjs`.
