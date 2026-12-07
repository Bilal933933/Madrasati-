import type { RagResult } from '../../src/shared/knowledge/rag.service.js';

const ARABIC_LETTER = /[\u0621-\u064A]/;
const DIACRITICS = /[\u064B-\u0652\u0670\u0640]/g;

const STOPWORDS = new Set([
  'ما',
  'ماذا',
  'هل',
  'كيف',
  'لماذا',
  'من',
  'في',
  'على',
  'عن',
  'إلى',
  'الى',
  'مع',
  'هو',
  'هي',
  'هذا',
  'هذه',
  'ذلك',
  'التي',
  'الذي',
  'أن',
  'ان',
  'أو',
  'او',
  'ثم',
  'لكن',
  'كل',
  'بين',
  'عند',
  'حتى',
  'مثال',
  'مثالا',
  'مثالاً',
  'بسيط',
  'بسيطة',
  'لي',
  'أعطني',
  'اعطني',
  'اشرح',
  'وضح',
]);

const ERROR_MARKERS = [
  'تعذّر على المساعد',
  'حدث خطأ',
  'غير مفعّل',
  'غير مهيّأة',
  'مصادقة المعلم',
  'المساعد مزدحم',
  'في الانتظار أطول',
  'Unauthorized',
  'Internal server error',
];

const INTERNAL_LABEL_MARKERS = [
  'الطبقة 1',
  'الطبقة 2',
  'الطبقة 3',
  'المحتوى الدراسي المسترجع',
  'نافذة السياق',
];

const NON_ARABIC_SCRIPT = /[\u0590-\u05FF\u0400-\u04FF]/;

export function normalizeArabic(text: string): string {
  return text
    .replace(DIACRITICS, '')
    .replace(/[^\u0621-\u064A0-9a-zA-Z\s]/g, ' ')
    .replace(/\s+/g, ' ')
    .trim();
}

export function significantTokens(text: string): string[] {
  return normalizeArabic(text)
    .split(' ')
    .filter((token) => token.length >= 3 && !STOPWORDS.has(token));
}

export function arabicRatio(text: string): number {
  const letters = [...text].filter((char) =>
    /[A-Za-z\u0621-\u064A]/.test(char),
  );
  if (letters.length === 0) return 0;
  return (
    letters.filter((char) => ARABIC_LETTER.test(char)).length / letters.length
  );
}

export function relevance(question: string, reply: string): number {
  const asked = significantTokens(question);
  if (asked.length === 0) return 0;
  const answered = new Set(significantTokens(reply));
  return asked.filter((token) => answered.has(token)).length / asked.length;
}

export function termHits(text: string, terms: string[]): string[] {
  return terms.filter((term) => text.includes(term));
}

export interface AnswerEvaluation {
  chars: number;
  words: number;
  arabicRatio: number;
  relevance: number;
  groundedTerms: string[];
  hardIssues: string[];
  warnings: string[];
}

export function evaluateAnswer(
  question: string,
  reply: string,
  contextTerms: string[],
): AnswerEvaluation {
  const words = reply.trim() === '' ? 0 : reply.trim().split(/\s+/).length;
  const ratio = arabicRatio(reply);
  const rel = relevance(question, reply);
  const grounded = termHits(reply, contextTerms);

  const hardIssues: string[] = [];
  const warnings: string[] = [];

  if (reply.trim() === '') hardIssues.push('رد فارغ');
  if (ratio < 0.2) hardIssues.push('الرد ليس عربيًا بدرجة كافية');
  if (ERROR_MARKERS.some((marker) => reply.includes(marker))) {
    hardIssues.push('الرد يحتوي رسالة خطأ');
  }
  if (rel < 0.1) hardIssues.push('صلة الرد بالسؤال ضعيفة جدًا');

  if (words < 40) warnings.push('الرد قصير (أقل من 40 كلمة)');
  if (words > 600) warnings.push('الرد طويل (أكثر من 600 كلمة)');
  if (grounded.length === 0 && contextTerms.length > 0) {
    warnings.push('لا مصطلحات من السياق المسترجع في الرد');
  }
  if (INTERNAL_LABEL_MARKERS.some((marker) => reply.includes(marker))) {
    warnings.push('تسريب تسميات السياق الداخلية إلى الرد');
  }
  if (NON_ARABIC_SCRIPT.test(reply)) {
    warnings.push('الرد يحتوي أحرفًا من كتابة غير عربية');
  }

  return {
    chars: reply.length,
    words,
    arabicRatio: Number(ratio.toFixed(2)),
    relevance: Number(rel.toFixed(2)),
    groundedTerms: grounded,
    hardIssues,
    warnings,
  };
}

export interface RetrievalEvaluation {
  latencyMs: number;
  lessons: number;
  sources: number;
  semanticHits: number;
  contentChars: number;
  matchedTerms: string[];
  hardIssues: string[];
  warnings: string[];
}

export function evaluateRetrieval(
  result: RagResult,
  expectedTerms: string[],
  latencyMs: number,
): RetrievalEvaluation {
  const matched = termHits(result.contentWindow, expectedTerms);
  const hardIssues: string[] = [];
  const warnings: string[] = [];

  if (result.contentWindow.trim().length < 50) {
    hardIssues.push('نافذة السياق شبه فارغة');
  }
  if (
    result.lessons.length +
      result.sources.length +
      result.semanticHits.length ===
    0
  ) {
    hardIssues.push('لا مصادر ولا دروس ولا مقاطع دلالية');
  }
  if (matched.length === 0) hardIssues.push('لم تظهر مصطلحات متوقعة في السياق');
  if (latencyMs > 10_000) warnings.push('الاسترجاع أبطأ من 10 ثوانٍ');
  if (result.semanticHits.length === 0) {
    warnings.push('لا مقاطع من قاعدة المتجهات (قد تكون غير مفهرسة)');
  }

  return {
    latencyMs,
    lessons: result.lessons.length,
    sources: result.sources.length,
    semanticHits: result.semanticHits.length,
    contentChars: result.contentWindow.length,
    matchedTerms: matched,
    hardIssues,
    warnings,
  };
}
