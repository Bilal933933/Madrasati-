/**
 * تبديل موديل الفلاش لايت عند استنفاد حد المزوّد أو تعذّر تشغيل الموديل.
 *
 * حصة Google المجانية محسوبة لكل مفتاح/مشروع ولكل موديل على حدة، فانتهاء حد
 * `gemini-3.5-flash-lite` بمفتاح لا يعني انتهاءه بمفتاح آخر ولا بموديل آخر.
 * نبقي مهلة تبريد لكل مسار (مفتاح + موديل) حتى لا تكرر الجلسات الجديدة تجربة
 * مسار معروف الانتهاء قبل أن يتعافى حده.
 */

const QUOTA_PATTERNS = [
  /"code"\s*:\s*429/,
  /RESOURCE_EXHAUSTED/i,
  /\bRATE_LIMIT\b/,
  /exceeded your current quota/i,
];

const UNAVAILABLE_PATTERNS = [
  /"code"\s*:\s*404/,
  /\bNOT_FOUND\b/,
  /no longer available/i,
  /model[^"]*not found/i,
  /no configured model/i,
];

export const DEFAULT_COOLDOWN_MS = 60_000;
/** موديل غير موجود أو مسحوب لا يستحق إعادة التجربة قريبًا. */
export const UNAVAILABLE_COOLDOWN_MS = 10 * 60_000;
const MIN_COOLDOWN_MS = 5_000;
const MAX_COOLDOWN_MS = 120_000;

/** هل السبب استنفاد حصة المزوّد (لا خطأ عابر أو مهلة)؟ */
export function isQuotaError(error: unknown): boolean {
  const message = messageOf(error);
  return QUOTA_PATTERNS.some((pattern) => pattern.test(message));
}

/** هل تعذّر استخدام الموديل نفسه (غير موجود أو مسحوب)؟ */
export function isModelUnavailableError(error: unknown): boolean {
  const message = messageOf(error);
  return UNAVAILABLE_PATTERNS.some((pattern) => pattern.test(message));
}

export type RotationTrigger = 'quota' | 'unavailable';

/**
 * سبب يستدعي الانتقال إلى الموديل التالي، أو `undefined` لخطأ لا يُعالج
 * بالتبديل (مهلة، انقطاع شبكة، خطأ برمجي).
 */
export function rotationTriggerOf(error: unknown): RotationTrigger | undefined {
  if (isQuotaError(error)) return 'quota';
  if (isModelUnavailableError(error)) return 'unavailable';
  return undefined;
}

/** مهلة التبريد المناسبة لسبب التبديل. */
export function cooldownFor(trigger: RotationTrigger, error: unknown): number {
  return trigger === 'quota'
    ? cooldownFromError(error)
    : UNAVAILABLE_COOLDOWN_MS;
}

/** مهلة التبريد من نص المزوّد (`Please retry in 18.55s`) وإلا الافتراضية. */
export function cooldownFromError(error: unknown): number {
  const message = messageOf(error);
  const match = /retry in ([\d.]+)\s*s/i.exec(message);
  if (match === null) return DEFAULT_COOLDOWN_MS;

  const seconds = Number(match[1]);
  if (!Number.isFinite(seconds) || seconds <= 0) return DEFAULT_COOLDOWN_MS;
  return Math.min(
    MAX_COOLDOWN_MS,
    Math.max(MIN_COOLDOWN_MS, Math.round(seconds * 1000)),
  );
}

function messageOf(error: unknown): string {
  if (error instanceof Error) return error.message;
  return typeof error === 'string' ? error : '';
}

export class ModelRotation {
  private readonly coolingUntil = new Map<string, number>();

  constructor(private readonly now: () => number = () => Date.now()) {}

  /** أول مسار خارج مهلة التبريد، وإلا الأول حتى لا نرفض الطلب محليًا. */
  pick(ids: readonly string[]): string {
    return ids.find((id) => !this.isCooling(id)) ?? ids[0] ?? '';
  }

  /** المسار التالي بعد `current` والذي لم ينته حده، أو `undefined`. */
  next(ids: readonly string[], current: string): string | undefined {
    const start = ids.indexOf(current);
    if (start < 0) return ids.find((id) => !this.isCooling(id));
    for (let index = start + 1; index < ids.length; index += 1) {
      const id = ids[index];
      if (id !== undefined && !this.isCooling(id)) return id;
    }
    return undefined;
  }

  markExhausted(id: string, cooldownMs = DEFAULT_COOLDOWN_MS): void {
    this.coolingUntil.set(id, this.now() + cooldownMs);
  }

  clear(id: string): void {
    this.coolingUntil.delete(id);
  }

  isCooling(id: string): boolean {
    const until = this.coolingUntil.get(id);
    if (until === undefined) return false;
    if (until > this.now()) return true;
    this.coolingUntil.delete(id);
    return false;
  }
}
