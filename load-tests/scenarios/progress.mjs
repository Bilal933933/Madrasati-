/* التقدم والإنجازات: قراءة صفحة المادة، الدروس المكتملة، وشاشة الإنجازات. */
export const name = 'progress';
export const cost = 3;

export async function run({ account, state, record }) {
  await record(name, () => account.get('/api/student/completed-lessons'));
  await record(name, () => account.get(`/api/student/subjects/${state.subjectSlug}`));
  await record(name, () => account.get('/api/achievements'));
}
