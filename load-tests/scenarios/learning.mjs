/* كتابة التقدم: بدء درس ثم إكماله — يفتح الإنجازات ويحدّث سجلات الطالب. */
export const name = 'learning';
export const cost = 2;

export async function run({ account, state, record }) {
  const slug = pick(state.writeLessonSlugs);
  await record(name, () => account.post(`/api/student/lessons/${slug}/start`));
  await record(name, () =>
    account.post(`/api/student/lessons/${slug}/complete`),
  );
}

function pick(values) {
  return values[Math.floor(Math.random() * values.length)];
}
