/* الدرس: القائمة ثم عرض كامل يعيد التدفق والامتحان المرتبط وتقدم الوحدة. */
export const name = 'lessons';
export const cost = 2;

export async function run({ account, state, record }) {
  const slug = pick(state.lessonSlugs);
  await record(name, () => account.get('/api/lessons'));
  await record(name, () => account.get(`/api/lessons/${slug}`));
}

function pick(values) {
  return values[Math.floor(Math.random() * values.length)];
}
