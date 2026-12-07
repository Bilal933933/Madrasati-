/* الزائر: شجرة المنهج العامة + معاينة درس + النسخة التجريبية. بلا تسجيل. */
export const name = 'visitor';
export const cost = 7;

export async function run({ account, state, record }) {
  await record(name, () => account.get('/api/explore/stages'));
  await record(name, () =>
    account.get(`/api/explore/stages/${state.stageKey}/grades`),
  );
  await record(name, () =>
    account.get(
      `/api/explore/stages/${state.stageKey}/grades/${state.gradeKey}/semesters`,
    ),
  );
  await record(name, () =>
    account.get(
      `/api/explore/stages/${state.stageKey}/grades/${state.gradeKey}/semesters/${state.semesterKey}/subjects`,
    ),
  );
  await record(name, () =>
    account.get(`/api/explore/subjects/${state.subjectSlug}`),
  );
  await record(name, () =>
    account.get(`/api/lessons/${state.previewSlug}/preview`),
  );
  await record(name, () => account.get('/api/trial'));
}
