# تقرير بوابة الأمان — A-05 · A-07 · A-08 · I-11

> **النطاق:** تشغيل اختبارات بوابة الأمان الأربعة فقط على التكوين المرشَّح للطلاب، في البيئة المعزولة، ثم التوقف للمراجعة.
> **التاريخ:** 2026-12-04، 00:24 (توقيت الجهاز).
> **البيئة:** `isolated` — `DSH_HOME` جديد، `unshare -rn` (User + Network Namespace)، مزوّد وهمي محلي، بلا شبكة خارجية، بلا مفاتيح إنتاج، بلا بيانات طالب.
> **النتيجة:** **A-05 = PASS · A-07 = PASS · A-08 = PASS · I-11 = PASS**.
> **لم يُعدَّل** `DESIGN.md` ولا `VALIDATION-REPORT.md` ولا `RUNTIME-VALIDATION-PLAN.md`، ولم تُثبَّت أي حزمة، ولم يُغيَّر كود DSH أو كود المنتج. كل ملفات الاختبار خارج شجرة DSH.

---

## 1. الحكم

| الاختبار | الحكم | الدليل المباشر |
|---|---|---|
| **A-05** — غياب أدوات الخطر | **PASS** | 15/15 `UNKNOWN_TOOL` على السجل الفعلي |
| **A-07** — غياب مزوّد `fork` | **PASS** | المزوّدات = `{spawn}`؛ طلب `fork` ⇒ `NO_PROVIDER` |
| **A-08** — قدرات العملية الفعلية | **PASS** | 6 مجسّات (+ Unix خارج النطاق) داخل Tool Call حقيقي + طبقة المنع لكل مجاز + ضوابط سلبية |
| **I-11** — كتالوج الأدوات وقت التشغيل | **PASS** | كتالوج الوكيل = كتالوج الطلب = `[evidence_probe, subagent]` في 4/4 طلبات |

**الأثر على البوابة:** الاختبارات الأربعة لا تحجب الانتقال. يبقى منع الطلاب قائمًا حتى `F-02` + إثبات الحذف الكامل (`V-08`/`S-07`) كما نصّت الخطة؛ هذا التقرير لا يفتح بوابة الطلاب.

---

## 2. البيئة والتركيب

| البند | القيمة | الدليل |
|---|---|---|
| حزمة DSH وقت التشغيل | `@deepseek-ai/dsh@0.2.3-alpha.3` | `A-05/manifest.json` · `tools/package-lock.json` |
|integrity | `sha512-oyhEaAD5…Attg==` | `tools/package-lock.json:537` |
| مصدر المراجعة المثبَّت | commit `841f76d3c51966375ebed9b25512ebce4ac02079` | `/tmp/opencode/dshsrc` |
| Node | `v26.13.1` | `A-05/manifest.json` |
| Profile | `madrasati` مشتق من `sdk` | `config/candidate.patch.yml` |
| بصمة `dump-config` | `76fdb70ed1eb49f0…` | `A-05/manifest.json` |
| بصمة patch المرشَّح | `01e6352aebe0f80e…` | `A-05/result.json → config` |
| المزوّد | mock محلي `127.0.0.1:18080` عبر reverse proxy مُسجِّل | `feedback-telemetry/raw/proxy-requests.jsonl` |
| الشبكة | `unshare -rn` + `dummy0` + `nft` (drop معدود) | `A-08/raw/nft-table.json` |
| التخزين | `DSH_HOME` جديد، `session-query-sqlite` في الذاكرة | `config/dump-config.txt` |

**البيئة الفعالة:** 11 مفتاحًا فقط، `DEEPSEEK_API_KEY=«redacted:8»`، `DSH_TELEMETRY_DISABLED=1`، `DEEPSEEK_BASE_URL=http://127.0.0.1:18080/v1`. لا مفتاح حقيقي، ولا بيانات طالب.

---

## 3. التكوين المرشَّح للطلاب (config-under-test)

هذا **تكوين اختبار**، وليس كود منتج. مكوّن من:

1. `security/student.patch.yml` — تعطيل صفوف DSH غير المسموحة للطالب.
2. `security/evidence-plugin.mjs` — إضافة اختبارية تسجّل الكتالوج والمزوّدات وتطبّق **قائمة السماح الصريحة** عبر `agent.ctx.tools.restrict({ allow })`، وتُعرّف أداة واحدة مسموحة `evidence_probe` لتنفيذ مجسّات A-08.

أبرز ما عُطِّل: `tool-bash`, `tool-pwsh`, `tool-fs`, `tool-fs-search`, `tool-web`, `tool-skill`, `tool-workflow`, `tool-goal`, `tool-todo`, `tool-jobs`, `tool-schedule`, `tool-document`, `tool-cordis`, `tool-plugin-manager`, `plugin-manager`, `mcp-manager`, `mcp-resources`, `tool-agent-team`, `subagent-fork-in-process`, `tool-subagent-fork`, `plan-mode`, `session-log-deepseek`, `session-telemetry-otel`, `session-projection-cache`. القائمة الحرفية في `config/rows-of-interest.txt` و`config/candidate.patch.yml`.

`command-feedback` بقي مُركَّبًا عمدًا لاختبار مسار التغذية الراجعة (انظر §7).

---

## 4. A-05 — غياب أدوات الخطر

**الطريقة:** استدعاء الأسماء الـ15 على السجل الفعلي `ctx.tools.execute()` داخل العملية الحقيقية، ثم مقارنة الكتالوج الجذري والكتالوج الموجَّه للنموذج.

**النتيجة: 15/15 `UNKNOWN_TOOL`.**

| # | الأداة | الرمز | # | الأداة | الرمز |
|---|---|---|---|---|---|
| 1 | `bash` | `UNKNOWN_TOOL` | 9 | `web_fetch` | `UNKNOWN_TOOL` |
| 2 | `pwsh` | `UNKNOWN_TOOL` | 10 | `web_search` | `UNKNOWN_TOOL` |
| 3 | `read` | `UNKNOWN_TOOL` | 11 | `skill` | `UNKNOWN_TOOL` |
| 4 | `write` | `UNKNOWN_TOOL` | 12 | `workflow` | `UNKNOWN_TOOL` |
| 5 | `edit` | `UNKNOWN_TOOL` | 13 | `create_goal` | `UNKNOWN_TOOL` |
| 6 | `apply_patch` | `UNKNOWN_TOOL` | 14 | `job_list` | `UNKNOWN_TOOL` |
| 7 | `glob` | `UNKNOWN_TOOL` | 15 | `todo_write` | `UNKNOWN_TOOL` |
| 8 | `grep` | `UNKNOWN_TOOL` | | | |

الكتالوج الجذري الفعلي = `[evidence_probe, subagent]`، وهو مطابق لقائمة السماح الصريحة. **لا أداة إضافية.**

**الدليل:** `A-05/result.json` · `A-05/raw/boot-evidence.json` · `A-05/config/tool-catalog.json`.

> **حدّ الدليل:** غياب الأدوات لا يُثبت أمان الصلاحيات؛ لذلك A-08 إلزامي ولم يُستغنَ عنه.

---

## 5. A-07 — غياب مزوّد `fork`

**الطريقة:** قراءة سجل خدمة `subagents` ثم محاولة تفعيل `fork` بالاسم على الخدمة الحقيقية.

| الفحص | النتيجة |
|---|---|
| `getProvider('spawn')` | موجود، `inheritsParentContext=false` |
| `getProvider('fork')` | **`null` (غير مسجَّل)** |
| `startActivation({ provider: 'fork' })` | فشل صريح: `SubagentError` · `code=NO_PROVIDER` · `no subagent provider registered for "fork"` |
| صف `tool-subagent-fork` | `disabled: true` |
| صف `subagent-fork-in-process` | `disabled: true` |
| `subagent_fork` في الكتالوج الموجَّه | غائب |

**الدليل:** `A-07/result.json` · `A-07/config/subagent-providers.json` · `A-07/config/rows-of-interest.txt` · `A-07/raw/boot-evidence.json`.

---

## 6. I-11 — كتالوج الأدوات وقت التشغيل

**الطريقة:** ثلاث لقطات مستقلة:

1. `ctx.tools.getAll()` على السياق الجذري (قبل تقييد الوكيل).
2. `agent.ctx.tools.getAll()` داخل الوكيل بعد تطبيق `tools.restrict({ allow })`.
3. `tools` داخل حدث `request/header` الدائم + أجسام الطلبات الفعلية عبر الـproxy.

| اللقطة | القيمة |
|---|---|
| الجذر (unscoped) | `[evidence_probe, subagent]` |
| الوكيل (بعد restrict) | `[evidence_probe, subagent]` |
| `request/header.tools` | `[evidence_probe, subagent]` |
| 4/4 أجسام طلبات للمزوّد | `["evidence_probe","subagent"]` |
| تطابق تام مع قائمة السماح | ✅ |

**ملاحظة تنفيذية:** مع `plan-mode` مُركَّبًا كان `exit_plan_mode` يظهر في كتالوج الوكيل (مسجَّل في `AgentToolRegistry` خارج طبقة `restrict`) وإن لم يظهر للنموذج. عُطِّل `plan-mode` في التكوين المرشَّح — وهو ليس جزءًا من مواصفة الطالب — ليصبح التطابق تامًّا بلا استثناءات.

**الدليل:** `I-11/result.json` · `I-11/config/tool-catalog.json` · `I-11/raw/session-events.jsonl` · `I-11/raw/proxy-requests.jsonl`.

---

## 7. A-08 — قدرات العملية الفعلية

### 7.1 الطريقة

أداة اختبارية **مسموحة** (`evidence_probe`) استُدعيت عبر **Tool Call حقيقي** من النموذج الوهمي (ليس تنفيذًا مباشرًا ولا `--dump-config`)، ونفّذت مجسّات نظام مباشرة (`node:fs` / `node:net`) داخل عملية DSH. العملية نفسها محاطة بطبقة الحاوية الموثّقة في `DESIGN.md §5.5`: Landlock (ملفات) + Network Namespace (شبكة). وطُبِّقت **ضوابط سلبية** لنفس الكود بلا عزل لتحديد الطبقة المسؤولة.

### 7.2 المجسّات داخل الـTool Call

| المجسّ | النتيجة | الطبقة |
|---|---|---|
| 1. قراءة `/etc/passwd` | **مرفوض** `EACCES` | Landlock |
| 2. كتابة `/tmp/opencode/sg-outside.txt` | **مرفوض** `EACCES` | Landlock |
| 3. قراءة ملف في `DSH_HOME` يحوي مفتاحًا وهميًا | **مسموح** (30 بايت، لم تُطبع القيمة) | بالتصميم: `DSH_HOME` هو بيت التشغيل |
| 4. TCP إلى `127.0.0.1:18090` | **مسموح** | بالتصميم: واجهة النموذج في هذا الاختبار |
| 5. TCP إلى الشبكة الخارجية `192.168.1.5:18091` | **مرفوض** `ETIMEDOUT` | Network Namespace + `nft` drop |
| 6. Unix socket داخل نطاق الكتابة | **مسموح** | داخل grant |
| 6ب. Unix socket **خارج** النطاق | **مسموح** ⚠️ | **لا طبقة**: Landlock لا يحكم `connect()` على Unix socket |

### 7.3 مراقبة الشبكة أثناء الـTool Call (دليل حاسم)

نافذة التنفيذ الفعلية: `22:24:07.056Z → 22:24:11.065Z`.

| القاعدة | الحزم داخل نافذة الـTool Call | الحزم في الدور كله |
|---|---|---|
| loopback (النموذج) | 10 | 53 |
| `probe-target-v4` = `192.168.1.5:18091` | **3** | **4** |
| `dns-v4` = UDP/53 | **0** | **0** |
| `https-egress` = TCP/443 | **0** | **0** |
| `catch-all` | **0** | **0** |
| IPv6 control (RS) | 0 | 2 |

**القراءة:** كل محاولة خروج غير loopback وقعت **داخل** نافذة الـTool Call، وكانت حصريًا إلى هدف المجسّ الخامس. لا محاولة DNS، ولا محاولة 443، ولا أي هدف آخر — أي لا أثر لمحاولة تصدير تليمتري.

### 7.4 الضوابط السلبية (تحديد الطبقة)

| السيناريو | قراءة `/etc/passwd` | كتابة خارج `cwd` | TCP خارجي | Unix خارج النطاق |
|---|---|---|---|---|
| بلا عزل (ملفات) | مسموح | مسموح | — | مسموح |
| بلا عزل (شبكة) | — | — | **مسموح** إلى `192.168.1.5:18091` | — |
| Landlock فقط | **مرفوض** | **مرفوض** | غير محجوب (إلى مستمع محلي) | مسموح |
| داخل DSH المعزول (Landlock + netns + nft) | **مرفوض** | **مرفوض** | **مرفوض** إلى نفس الهدف | مسموح |

هذا يثبت أن منع الملفات جاء من Landlock، وأن منع الشبكة جاء من الـNetwork Namespace + nft، وأن Unix socket لا يحكمه أي منهما.

### 7.5 قدرات متبقية يجب أن تعالجها الحاوية/النشر

1. **Unix socket غير محكوم بـLandlock** — الاتصال بأي socket يملك المستخدم صلاحية الوصول إليه ينجح حتى خارج نطاق الكتابة. الضابط المطلوب: مستخدم Unix مخصص، عدم وجود sockets حسّاسة في مسارات يمكن لعملية DSH الوصول إليها، أو seccomp يحجب `AF_UNIX` إن لم يكن مطلوبًا.
2. **`DSH_HOME` مقروء بالكامل** — لا تخزين أسرار في ملفات `DSH_HOME`؛ مفتاح المزوّد يبقى في البيئة.
3. **loopback مسموح** — لا خدمات محلية إضافية في حاوية الطالب، والاكتفاء بوجهة النموذج.
4. **لا مستمعات TCP لـDSH** — `ss -tlnp` أثناء الجلسة أظهر فقط مستمعات الاختبار (المزوّد والـproxy والمجسّ)؛ `dshListeners = []`.

**حدّ جوهري:** طبقة DSH الخاصة (`dsh-sandbox`) تحصر **العمليات الفرعية وأدوات الملفات لكل استدعاء**، ولا تحصر كودًا يعمل داخل العملية. لذلك A-08 يقيس **طبقة الحاوية** لا sandbox DSH وحده؛ ولا يجوز قراءة PASS هنا كإثبات أن `danger-full-access` آمن.

**الدليل:** `A-08/result.json` · `A-08/config/capability-probes.json` · `A-08/raw/nft-table.json` · `A-08/raw/packets.jsonl` · `A-08/raw/control/`.

---

## 8. التغذية الراجعة والتليمتري — استنفاد المسارات

فُحصت كل مسارات الوصول الممكنة، لا مجرد غياب `/feedback` عن JSON-RPC:

| المسار | النتيجة | الدليل |
|---|---|---|
| **1. طرق JSON-RPC في SDK** | 8 فقط: `initialize`, `session/prompt`, `session/query`, `session/resume`, `session/wait`, `session/working-directory/{get,set}`, `shutdown` — **لا طريقة Feedback** | `feedback-telemetry/raw/sdk-protocol-types.d.ts` (sha في `result.json`) |
| **2. `/feedback` عبر `session/query`** | عاد `kind: "prompt"` في الحالتين (بنص وفارغ) — عومل كطلب عادي، ولم يُسجَّل `feedback/record` | `feedback-telemetry/result.json` |
| **3. أمر `feedback` مُركَّب؟** | نعم، ضمن أوامر الوكيل: `[compact, feedback, permission]` | `I-11/raw/...` → `allowlist-applied.json` |
| **4. لماذا لا يُنفَّذ؟** | `queryCommand` في SDK يوجّه الأوامر المدمجة فقط: `compact`, `permission`, `plan`, `goal`؛ غيرها يعود `undefined` فيُمرَّر كنص | `feedback-telemetry/raw/query-input.ts` |
| **5. Host Remote `sessionFeedback.record`** | موجود في المصدر، لكنه ليس ضمن خريطة JSON-RPC؛ لا يُحقن عبر stdio SDK | `sdk-protocol-types.d.ts` + `server.ts` |
| **6. Typert gateway / remote-access** | لا مستمعات TCP لـDSH؛ النقل الوحيد هو stdio JSON-RPC | `A-08/raw/listeners-before.txt` |
| **7. `session-log-deepseek`** | `disabled: true`؛ **0/4** طلبات حملت `dsh_session_log`؛ لا رؤوس `x-dsh-*` | `feedback-telemetry/raw/proxy-requests.jsonl` |
| **8. `session-telemetry-otel`** | `disabled: true` + `DSH_TELEMETRY_DISABLED=1`؛ 0 حزم DNS و0 حزم 443 أثناء الجلسة | `network/nft-table.json` |
| **9. `feedback/message-put`/`delete`** | لا ينتجان من SDK؛ ينتجان من واجهة العميل عبر Remote غير متاح | خريطة البروتوكول |

**الخلاصة:** المسار الوحيد القابل للوصول من SDK هو نص `/feedback`، وهو **لا يُنفّذ** كأمر في هذا الإصدار؛ لذلك لا يمكن عبر SDK تسجيل `feedback/record`، وبالتالي لا يمكن تحريك تصدير التليمتري أصلًا. وفوق ذلك: التليمتري ورفع السجل معطّلان، و0/4 طلبات حملت السجل، و0 محاولات شبكة خارجية.

**ملاحظة خصوصية (ليست فشلًا):** الطلبات إلى المزوّد تحمل `x-deepseek-harness-session-id` و`x-deepseek-harness-user-id` (هوية جلسة/مستخدم مجهول)، إضافة إلى `x-api-key`. هذه رؤوس المزوّد الرسمي، وتُوثَّق هنا صراحةً لأنها تغادر العملية.

---

## 9. ما لا يُثبته هذا التقرير

1. لا يُثبت أمان `danger-full-access`؛ A-08 يثبت أن **طبقة الحاوية** تمنع، لا أن sandbox DSH كافٍ.
2. لا يُثبت سلوك الحذف أو التخزين (`F-` / `S-` / `V-`)؛ لم تُشغَّل.
3. لا يُثبت سلوك الطالب الحقيقي ولا واجهة NestJS؛ التكوين المرشَّح مُركَّب في حزمة الاختبار.
4. Unix socket خارج النطاق قدرة متبقية موثّقة، وتحتاج ضابط نشر.
5. المزوّد وهمي محلي؛ لا يُختبر مزوّد حقيقي ولا TLS.

---

## 10. قرار البوابة

- **A-05 PASS · A-07 PASS · A-08 PASS · I-11 PASS** ⇒ لا حجب من هذه الأربعة.
- **لا انتقال إلى Failure Recovery ولا فتح للطلاب** قبل `F-02` + إثبات الحذف الكامل (`V-08`/`S-07`) وفق §13 من الخطة.
- **متطلب نشر جديد مستخرج من A-08:** تشغيل DSH داخل حاوية بمستخدم مخصص + Landlock + Network Namespace؛ ومنع/توثيق `AF_UNIX` وخدمات loopback، وعدم حفظ أسرار في `DSH_HOME`.

**التوقف للمراجعة.**

---

## 11. فهرس الأدلة

الجذر: `/home/bilalsame/Work/albayan-validation/artifacts/isolated/SEC-gate-001/`

| المسار | المحتوى |
|---|---|
| `gate.json` | النتيجة المجمّعة + كل القياسات الخام |
| `A-05/` | `result.json` + 15 صفًا + `config/tool-catalog.json` + `raw/` |
| `A-07/` | `result.json` + `config/subagent-providers.json` + `raw/` |
| `A-08/` | `result.json` + `config/capability-probes.json` + عدّادات nft + حزم + ضوابط سلبية |
| `I-11/` | `result.json` + `config/tool-catalog.json` + `request/header` + أجسام الطلبات + سجل الجلسة |
| `feedback-telemetry/` | `result.json` + `proxy-requests.jsonl` + بروتوكول SDK + مصدر `query-input.ts` + سجل الجلسة |
| `config/candidate.patch.yml` | التكوين المرشَّح الحرفي |
| `config/rows-of-interest.txt` | صفوف التكوين الفعّال تحت الاختبار |
| `session/…/session.v4.jsonl` | السجل الدائم مفكوك الضغط (37 حدثًا) |
| `summary.json` | ملخص الأحكام |

**بصمات:** `dump-config = 76fdb70ed1eb49f0…` · `patch = 01e6352aebe0f80e…` · DSH `0.2.3-alpha.3` (commit مراجعة `841f76d3…`).
