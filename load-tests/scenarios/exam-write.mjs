/*
 * كتابة الامتحان: بدء محاولة، إجابة سؤال واحد، ثم تسليمها.
 * الامتحان الواحد يقبل محاولة جارية واحدة، لذلك نمنع التداخل داخل العملية
 * الواحدة بدل إغراق التقرير بأخطاء «لديك محاولة جارية» المتوقعة.
 */
export const name = 'examFlow';
export const cost = 3;

let busy = false;

export async function run({ account, state, record, counters }) {
  if (state.writeExamId === undefined) return;
  if (busy) {
    counters.examBusy += 1;
    return;
  }

  busy = true;
  try {
    const start = await record(name, () =>
      account.post(`/api/exams/${state.writeExamId}/start`),
    );
    const attempt = start?.body?.data;
    const question = attempt?.questions?.[0];
    const optionId = question?.options?.[0]?.id;

    if (attempt?.id && question?.id && optionId !== undefined) {
      await record(name, () =>
        account.put(`/api/exams/attempts/${attempt.id}/questions/${question.id}`, {
          selected_option_id: optionId,
        }),
      );
    }

    if (attempt?.id) {
      await record(name, () =>
        account.post(`/api/exams/attempts/${attempt.id}/submit`),
      );
    }
  } finally {
    busy = false;
  }
}
