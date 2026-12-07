import type {
  StudentProfileContext,
  StudentQuestionData,
} from '../../../shared/student-context/context.types.js';
import { formatCurriculumContext } from './curriculum.formatter.js';
import { formatStudentProfile } from './profile.formatter.js';
import { formatStudentQuestionData } from './question-data.formatter.js';

function profile(
  placement: Partial<StudentProfileContext['placement']> = {},
): StudentProfileContext {
  return {
    student: { name: 'أحمد' },
    placement: {
      gradeId: 8,
      gradeName: 'الصف الثالث الإعدادي',
      stageName: 'الإعدادي',
      semesterName: 'الفصل الأول',
      currentSubjectId: 5,
      currentSubjectName: 'اللغة العربية',
      ...placement,
    },
  };
}

describe('formatStudentProfile', () => {
  it('includes the placement fields that exist', () => {
    const text = formatStudentProfile(profile());

    expect(text).toContain('اسم الطالب: أحمد');
    expect(text).toContain('الصف: الصف الثالث الإعدادي');
    expect(text).toContain('المادة الحالية: اللغة العربية');
  });

  it('omits missing optional fields instead of printing null', () => {
    const text = formatStudentProfile(
      profile({ gradeName: null, currentSubjectName: null }),
    );

    expect(text).not.toContain('null');
    expect(text).toContain('اسم الطالب: أحمد');
  });
});

describe('formatStudentQuestionData', () => {
  it('returns an empty string when no data was requested', () => {
    expect(formatStudentQuestionData([])).toBe('');
  });

  it('formats performance, progress, weak areas and achievements', () => {
    const data: StudentQuestionData[] = [
      {
        category: 'performance',
        data: {
          attemptsCount: 3,
          passedCount: 2,
          averageScore: 75,
          bestScore: 90,
          weakestExamType: null,
        },
      },
      {
        category: 'progress',
        data: {
          completedCount: 12,
          perSubject: [],
          lastLesson: { id: 1, title: 'الوراثة', courseName: 'الأحياء' },
          dailyStreak: 4,
        },
      },
      {
        category: 'weakAreas',
        data: [{ lessonId: 2, lessonTitle: 'الضمائر', errorCount: 3 }],
      },
      { category: 'achievements', data: [] },
    ];

    const text = formatStudentQuestionData(data);

    expect(text).toContain('3 محاولة');
    expect(text).toContain('75.0٪');
    expect(text).toContain('الوراثة في مادة الأحياء');
    expect(text).toContain('الضمائر (3 أخطاء)');
    expect(text).toContain('لا توجد إنجازات مسجلة');
  });

  it('marks a missing average as unavailable', () => {
    const text = formatStudentQuestionData([
      {
        category: 'performance',
        data: {
          attemptsCount: 0,
          passedCount: 0,
          averageScore: null,
          bestScore: null,
          weakestExamType: null,
        },
      },
    ]);

    expect(text).toContain('المتوسط غير متاح');
  });
});

describe('formatCurriculumContext', () => {
  it('tells the model to admit when nothing matches', () => {
    const text = formatCurriculumContext('');

    expect(text).toContain('لا يوجد مقطع مطابق');
    expect(text).toContain('لا تختلق');
  });

  it('passes the retrieved window with citation rules', () => {
    const text = formatCurriculumContext('شرح الفاعل');

    expect(text).toContain('شرح الفاعل');
    expect(text).toContain('اسم الكتاب ورقم الصفحة');
  });
});
