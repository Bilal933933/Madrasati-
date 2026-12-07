import { normalizeArabic } from '../../../shared/knowledge/rag.tokenizer.js';
import type { StudentDataCategory } from '../../../shared/student-context/context.types.js';

interface CategoryPattern {
  category: StudentDataCategory;
  pattern: RegExp;
}

const CATEGORY_PATTERNS: readonly CategoryPattern[] = [
  {
    category: 'performance',
    pattern:
      /(نتائج(?:ي| الاختبارات)?|درجاتي|اختباراتي|امتحاناتي|متوسط درجاتي|ادائي|مستواي|نجاحي|رسوبي)/u,
  },
  {
    category: 'progress',
    pattern:
      /(تقدمي|دروسي|الدروس التي اكملتها|عدد الدروس التي اكملتها|مواظبتي|استمراري)/u,
  },
  {
    category: 'weakAreas',
    pattern: /(نقاط ضعفي|ضعفي|اخطائي|اخطائي المتكرره|الصعوبات التي اواجهها)/u,
  },
  {
    category: 'achievements',
    pattern: /(انجازاتي|اوسمتي|المكافات التي حصلت عليها)/u,
  },
];

/** يصنّف السؤال إلى بيانات الطالب المطلوبة؛ السؤال العام يعيد قائمة فارغة. */
export function studentDataCategories(question: string): StudentDataCategory[] {
  const text = normalizeArabic(question).toLowerCase();
  return CATEGORY_PATTERNS.filter(({ pattern }) => pattern.test(text)).map(
    ({ category }) => category,
  );
}
