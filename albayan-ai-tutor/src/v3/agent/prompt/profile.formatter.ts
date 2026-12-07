import type { StudentProfileContext } from '../../../shared/student-context/context.types.js';

/** الملف الأساسي للطالب — يُرسل مرة واحدة في أول دور للجلسة. */
export function formatStudentProfile(profile: StudentProfileContext): string {
  const placement = profile.placement;
  const fields = [
    `اسم الطالب: ${profile.student.name}`,
    placement.stageName ? `المرحلة: ${placement.stageName}` : null,
    placement.gradeName ? `الصف: ${placement.gradeName}` : null,
    placement.semesterName ? `الفصل الدراسي: ${placement.semesterName}` : null,
    placement.currentSubjectName
      ? `المادة الحالية: ${placement.currentSubjectName}`
      : null,
  ].filter((field): field is string => field !== null);

  return `معلومات الطالب الأساسية لهذه المحادثة، استخدمها للتخصيص فقط:\n${fields.join('\n')}`;
}
