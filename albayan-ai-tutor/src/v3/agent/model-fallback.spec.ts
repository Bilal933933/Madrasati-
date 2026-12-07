import {
  cooldownFor,
  cooldownFromError,
  DEFAULT_COOLDOWN_MS,
  isModelUnavailableError,
  isQuotaError,
  ModelRotation,
  rotationTriggerOf,
  UNAVAILABLE_COOLDOWN_MS,
} from './model-fallback.js';

/** نص خطأ كما يصل من DSH عند استنفاد حصة Google. */
const GOOGLE_QUOTA =
  '{"error":{"message":"{\\"error\\": {\\"code\\": 429, \\"message\\": \\"You exceeded your current quota... ' +
  'RESOURCE_EXHAUSTED ... Please retry in 18.553983126s.\\"}}"}';

describe('isQuotaError', () => {
  it('detects a provider quota failure', () => {
    expect(isQuotaError(new Error(GOOGLE_QUOTA))).toBe(true);
    expect(isQuotaError(new Error('provider said: "code": 429'))).toBe(true);
    expect(isQuotaError(new Error('RATE_LIMIT'))).toBe(true);
    expect(
      isQuotaError(new Error('You exceeded your current quota, please check')),
    ).toBe(true);
  });

  it('leaves transport and timeout failures to the normal error path', () => {
    expect(isQuotaError(new Error('session/wait timed out'))).toBe(false);
    expect(isQuotaError(new Error('DSH exited (code=1, signal=null)'))).toBe(
      false,
    );
    expect(isQuotaError('not an error')).toBe(false);
    expect(isQuotaError(undefined)).toBe(false);
  });
});

describe('cooldownFromError', () => {
  it('uses the provider retry hint', () => {
    expect(cooldownFromError(new Error(GOOGLE_QUOTA))).toBe(18_554);
  });

  it('clamps absurd hints and falls back to the default', () => {
    expect(cooldownFromError(new Error('Please retry in 0.1s'))).toBe(5_000);
    expect(cooldownFromError(new Error('Please retry in 9000s'))).toBe(120_000);
    expect(cooldownFromError(new Error('quota exceeded'))).toBe(
      DEFAULT_COOLDOWN_MS,
    );
  });
});

describe('rotationTriggerOf', () => {
  it('detects a retired or unknown model', () => {
    expect(
      isModelUnavailableError(
        new Error('{"error":{"code": 404, "message":"models/x is not found"}}'),
      ),
    ).toBe(true);
    expect(
      isModelUnavailableError(
        new Error('models/gemini-2.5-flash-lite is no longer available'),
      ),
    ).toBe(true);
    expect(
      isModelUnavailableError(
        new Error('pi-ai provider "google" has no configured model "x"'),
      ),
    ).toBe(true);
    expect(isModelUnavailableError(new Error('session/wait timed out'))).toBe(
      false,
    );
  });

  it('maps each failure to its trigger and cooldown', () => {
    expect(rotationTriggerOf(new Error(GOOGLE_QUOTA))).toBe('quota');
    expect(rotationTriggerOf(new Error('NOT_FOUND: model'))).toBe(
      'unavailable',
    );
    expect(rotationTriggerOf(new Error('fetch failed'))).toBeUndefined();

    expect(cooldownFor('quota', new Error(GOOGLE_QUOTA))).toBe(18_554);
    expect(cooldownFor('unavailable', new Error('404'))).toBe(
      UNAVAILABLE_COOLDOWN_MS,
    );
  });
});

describe('ModelRotation', () => {
  const models = ['primary-lite', 'backup-lite', 'third-lite'];

  it('picks the first model outside its cooldown', () => {
    const rotation = new ModelRotation();
    expect(rotation.pick(models)).toBe('primary-lite');

    rotation.markExhausted('primary-lite', 60_000);
    expect(rotation.pick(models)).toBe('backup-lite');

    rotation.markExhausted('backup-lite', 60_000);
    expect(rotation.pick(models)).toBe('third-lite');
  });

  it('falls back to the primary when every model is cooling', () => {
    const rotation = new ModelRotation();
    for (const model of models) rotation.markExhausted(model, 60_000);
    expect(rotation.pick(models)).toBe('primary-lite');
  });

  it('walks forward only and stops at the end of the chain', () => {
    const rotation = new ModelRotation();
    expect(rotation.next(models, 'primary-lite')).toBe('backup-lite');
    expect(rotation.next(models, 'third-lite')).toBeUndefined();

    rotation.markExhausted('backup-lite', 60_000);
    expect(rotation.next(models, 'primary-lite')).toBe('third-lite');
  });

  it('keeps a model in cooldown until it expires', () => {
    let now = 1_000;
    const rotation = new ModelRotation(() => now);
    rotation.markExhausted('primary-lite', 10_000);

    now = 5_000;
    expect(rotation.isCooling('primary-lite')).toBe(true);

    now = 11_000;
    expect(rotation.isCooling('primary-lite')).toBe(false);
    expect(rotation.pick(models)).toBe('primary-lite');
  });

  it('clears the cooldown after a successful turn', () => {
    const rotation = new ModelRotation();
    rotation.markExhausted('primary-lite', 60_000);
    rotation.clear('primary-lite');
    expect(rotation.isCooling('primary-lite')).toBe(false);
  });
});
