import type { StudentQuestionData } from '../../../shared/student-context/context.types.js';
import { assertNever } from '../assert-never.js';

/** بيانات الطالب المرتبطة بالسؤال الحالي فقط (لا تُرسل إلا عند طلبها). */
export function formatStudentQuestionData(data: StudentQuestionData[]): string {
  if (data.length === 0) return '';

  const details = data.map((item) => {
    switch (item.category) {
      case 'performance': {
        const average =
          item.data.averageScore === null
            ? 'غير متاح'
            : `${item.data.averageScore.toFixed(1)}٪`;
        return `نتائج الاختبارات: ${item.data.attemptsCount} محاولة، ${item.data.passedCount} اجتياز، المتوسط ${average}، أعلى نتيجة ${item.data.bestScore ?? 'غير متاحة'}`;
      }
      case 'progress': {
        const lastLesson = item.data.lastLesson
          ? `${item.data.lastLesson.title} في مادة ${item.data.lastLesson.courseName}`
          : 'لا يوجد درس مكتمل مسجل';
        return `التقدم الدراسي: ${item.data.completedCount} درسًا مكتملًا، المواظبة ${item.data.dailyStreak} يومًا، وآخر درس ${lastLesson}`;
      }
      case 'weakAreas':
        return item.data.length === 0
          ? 'نقاط الضعف: لا توجد أخطاء مسجلة في الاختبارات المكتملة'
          : `نقاط الضعف: ${item.data.map((area) => `${area.lessonTitle} (${area.errorCount} أخطاء)`).join('، ')}`;
      case 'achievements':
        return item.data.length === 0
          ? 'الإنجازات: لا توجد إنجازات مسجلة'
          : `الإنجازات: ${item.data.map((achievement) => achievement.title).join('، ')}`;
      default:
        return assertNever(item);
    }
  });

  return `بيانات الطالب المرتبطة بالسؤال:\n${details.join('\n')}`;
}
