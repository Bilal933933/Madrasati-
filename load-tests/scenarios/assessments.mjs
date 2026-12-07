/* الاختبارات القصيرة (Assessments): القائمة ثم تقييم بسؤالاته. */
export const name = 'assessments';
export const cost = 2;

export async function run({ account, state, record }) {
  const id = pick(state.assessmentIds);
  await record(name, () => account.get('/api/assessments'));
  await record(name, () => account.get(`/api/assessments/${id}`));
}

function pick(values) {
  return values[Math.floor(Math.random() * values.length)];
}
