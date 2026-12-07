/* المساعد الذكي: محادثة لكل مسار، والسؤال نفسه عبر الطابور والحصة. */
export const name = 'ai';
export const cost = 1;

const QUESTIONS = [
  'ما هو الفاعل في الجملة الفعلية؟',
  'ما وظائف أجزاء النبات؟',
  'كيف نجمع الكسور البسيطة؟',
  'اشرح الفرق بين المبتدأ والخبر بمثال.',
];

export async function run({ account, lane, record, ensureAiThread }) {
  const threadId = await ensureAiThread(lane);
  const text = QUESTIONS[Math.floor(Math.random() * QUESTIONS.length)];
  await record(name, () =>
    account.aiPost(`/api/agent/threads/${threadId}/prompt`, { text }),
  );
}
