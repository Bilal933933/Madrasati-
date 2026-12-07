import { ConfigService } from '@nestjs/config';
import { existsSync, mkdirSync } from 'node:fs';
import { join, resolve } from 'node:path';
import { AppError } from '../../shared/common/errors/app-error.js';
import { ErrorCode } from '../../shared/common/errors/error-codes.js';

/** مسار واحد: مفتاح + موديل. حصة Google تُحسب لكل مفتاح/مشروع ولكل موديل. */
export interface ProviderRoute {
  /** معرّف آمن للسجلات وخرائط التبريد — لا يحتوي أي جزء من المفتاح. */
  id: string;
  /** موقع المفتاح في السلسلة (يبدأ من 1) — للسجلات فقط. */
  keyIndex: number;
  model: string;
  apiKey: string | undefined;
}

/** كل ما يحتاجه تشغيل جلسة DSH وطابور الأدوار، مقروءًا من البيئة ومتحقَّقًا منه. */
export interface RuntimeSettings {
  binPath: string;
  dshHome: string;
  agentsHome: string;
  profile: string;
  provider: string;
  model: string;
  /**
   * سلسلة موديلات الفلاش لايت: الأساسي أولًا ثم بدائل ذات حصص مستقلة.
   * عنصر واحد يعني تعطيل التبديل بين الموديلات.
   */
  models: string[];
  /**
   * حاصل ضرب المفاتيح في الموديلات، مرتبًا بالموديل ثم المفتاح: يُستنفد كل
   * مفاتيح الموديل الأساسي قبل الانتقال إلى الموديل التالي.
   */
  routes: ProviderRoute[];
  permissionMode: string;
  baseUrl: string | undefined;
  apiKey: string | undefined;
  workRoot: string;
  maxSessions: number;
  maxSessionsPerUser: number;
  maxPendingPerUser: number;
  queueLimit: number;
  queueTimeoutMs: number;
  promptTimeoutMs: number;
  drainTimeoutMs: number;
}

export const DEFAULT_MAX_SESSIONS = 4;
export const DEFAULT_MAX_SESSIONS_PER_USER = 2;
export const DEFAULT_MAX_PENDING_PER_USER = 3;
export const DEFAULT_QUEUE_LIMIT = 64;
export const DEFAULT_QUEUE_TIMEOUT_MS = 60_000;
export const DEFAULT_IDLE_MS = 5 * 60_000;
export const DEFAULT_PROMPT_TIMEOUT_MS = 120_000;
export const DEFAULT_DRAIN_TIMEOUT_MS = 30_000;

/** يقرأ الرقم بلا رفع خطأ — للمقاييس أثناء التشغيل أو الإغلاق. */
export function readIntOr(
  config: ConfigService,
  key: string,
  fallback: number,
): number {
  const raw = config.get<string>(key);
  if (raw === undefined || raw === '') return fallback;
  const value = Number(raw);
  return Number.isSafeInteger(value) && value > 0 ? value : fallback;
}

export function loadRuntimeSettings(config: ConfigService): RuntimeSettings {
  const binPath = requiredAbsolute(config, 'AGENT_DSH_BIN');
  const dshHome = requiredAbsolute(config, 'AGENT_DSH_HOME');
  const workRoot = requiredAbsolute(config, 'AGENT_WORK_ROOT');
  const agentsHome = config.get<string>('AGENT_DSH_AGENTS_HOME');

  if (!existsSync(binPath)) {
    throw new AppError({
      code: ErrorCode.INTERNAL,
      status: 503,
      userMessage: 'خدمة المساعد غير مهيّأة على هذا الخادم.',
      details: { missing: 'AGENT_DSH_BIN', path: binPath },
    });
  }
  mkdirSync(dshHome, { recursive: true, mode: 0o700 });
  mkdirSync(workRoot, { recursive: true, mode: 0o700 });

  const model = config.get<string>('AGENT_MODEL') ?? 'deepseek-flash';
  const models = modelChain(config, model);
  const apiKeys = apiKeyChain(config);

  return {
    binPath,
    dshHome,
    agentsHome:
      agentsHome !== undefined && agentsHome !== ''
        ? resolve(agentsHome)
        : join(dshHome, 'agents'),
    profile: config.get<string>('AGENT_DSH_PROFILE') ?? 'madrasati',
    provider: config.get<string>('AGENT_MODEL_PROVIDER') ?? 'deepseek-official',
    model,
    models,
    routes: routesFor(models, apiKeys),
    permissionMode: optional(config, 'AGENT_DSH_PERMISSION_MODE') ?? 'student',
    baseUrl: optional(config, 'AGENT_DSH_BASE_URL'),
    apiKey:
      optional(config, 'AGENT_DSH_API_KEY') ?? process.env.DEEPSEEK_API_KEY,
    workRoot,
    maxSessions: positiveInt(
      config,
      'AGENT_RUNTIME_MAX_SESSIONS',
      DEFAULT_MAX_SESSIONS,
    ),
    maxSessionsPerUser: positiveInt(
      config,
      'AGENT_RUNTIME_MAX_SESSIONS_PER_USER',
      DEFAULT_MAX_SESSIONS_PER_USER,
    ),
    maxPendingPerUser: positiveInt(
      config,
      'AGENT_RUNTIME_MAX_PENDING_PER_USER',
      DEFAULT_MAX_PENDING_PER_USER,
    ),
    queueLimit: positiveInt(
      config,
      'AGENT_RUNTIME_QUEUE_LIMIT',
      DEFAULT_QUEUE_LIMIT,
    ),
    queueTimeoutMs: positiveInt(
      config,
      'AGENT_RUNTIME_QUEUE_TIMEOUT_MS',
      DEFAULT_QUEUE_TIMEOUT_MS,
    ),
    promptTimeoutMs: positiveInt(
      config,
      'AGENT_RUNTIME_PROMPT_TIMEOUT_MS',
      DEFAULT_PROMPT_TIMEOUT_MS,
    ),
    drainTimeoutMs: positiveInt(
      config,
      'AGENT_RUNTIME_DRAIN_TIMEOUT_MS',
      DEFAULT_DRAIN_TIMEOUT_MS,
    ),
  };
}

function requiredAbsolute(config: ConfigService, key: string): string {
  const value = config.get<string>(key);
  if (value === undefined || value === '' || !value.startsWith('/')) {
    throw new AppError({
      code: ErrorCode.INTERNAL,
      status: 503,
      userMessage: 'خدمة المساعد غير مهيّأة على هذا الخادم.',
      details: { missing: key },
    });
  }
  return resolve(value);
}

function optional(config: ConfigService, key: string): string | undefined {
  const value = config.get<string>(key);
  return value === undefined || value === '' ? undefined : value;
}

/** الأساسي أولًا ثم البدائل، بلا تكرار: `AGENT_MODEL_FALLBACKS` مفصولة بفواصل. */
function modelChain(config: ConfigService, model: string): string[] {
  const raw = config.get<string>('AGENT_MODEL_FALLBACKS') ?? '';
  const fallbacks = raw
    .split(',')
    .map((value) => value.trim())
    .filter((value) => value !== '');
  return [...new Set([model, ...fallbacks])];
}

/**
 * مفاتيح Google المتاحة بلا تكرار. `AGENT_GOOGLE_API_KEYS` أولًا (مفصولة
 * بفواصل)، وإلا `GEMINI_API_KEY` ثم `GEMINI_API_KEY_2..9`. عند غيابها كلها
 * يبقى مسار واحد بلا مفتاح، ويعتمد DSH على بيئته الخاصة.
 */
function apiKeyChain(config: ConfigService): Array<string | undefined> {
  const explicit = config.get<string>('AGENT_GOOGLE_API_KEYS') ?? '';
  const listed = explicit
    .split(',')
    .map((value) => value.trim())
    .filter((value) => value !== '');

  const keys = [...listed];
  if (keys.length === 0) {
    const names = [
      'GEMINI_API_KEY',
      ...Array.from({ length: 8 }, (_, index) => `GEMINI_API_KEY_${index + 2}`),
      'AGENT_GOOGLE_API_KEY',
      'GOOGLE_API_KEY',
    ];
    for (const name of names) {
      const value = config.get<string>(name)?.trim();
      if (value !== undefined && value !== '') keys.push(value);
    }
  }

  const unique = [...new Set(keys)];
  return unique.length > 0 ? unique : [undefined];
}

/** لكل موديل: مسار لكل مفتاح، حتى تُستهلك كل الحصص المستقلة قبل تغيير الموديل. */
function routesFor(
  models: string[],
  keys: Array<string | undefined>,
): ProviderRoute[] {
  return models.flatMap((model) =>
    keys.map((apiKey, index) => ({
      id: `${model}#${index + 1}`,
      keyIndex: index + 1,
      model,
      apiKey,
    })),
  );
}

function positiveInt(
  config: ConfigService,
  key: string,
  fallback: number,
): number {
  const raw = config.get<string>(key);
  if (raw === undefined || raw === '') return fallback;
  const value = Number(raw);
  if (!Number.isSafeInteger(value) || value <= 0) {
    throw new AppError({
      code: ErrorCode.INTERNAL,
      status: 503,
      userMessage: 'خدمة المساعد غير مهيّأة على هذا الخادم.',
      details: { invalid: key, value: raw },
    });
  }
  return value;
}
