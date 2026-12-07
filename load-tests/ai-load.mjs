/*
 * واجهة متوافقة مع التشغيل القديم: نفس متغيرات AI_* لكنها تشغّل وضع
 * المساعد الذكي وحده عبر المحرك الموحّد.
 */
process.env.LOAD_MODE ??= 'ai';

const { run } = await import('./run-load.mjs');
await run();
