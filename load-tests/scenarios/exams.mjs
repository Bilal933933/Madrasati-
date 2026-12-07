/* الامتحانات: قراءة فقط. القائمة تعمل حتى لو لم توجد امتحانات منشورة. */
export const name = 'exams';
export const cost = 2;

export async function run({ account, state, record }) {
  await record(name, () => account.get('/api/exams'));
  if (state.examIds.length === 0) return;

  const id = pick(state.examIds);
  await record(name, () => account.get(`/api/exams/${id}`));
  await record(name, () => account.get(`/api/exams/${id}/attempts`));
}

function pick(values) {
  return values[Math.floor(Math.random() * values.length)];
}
