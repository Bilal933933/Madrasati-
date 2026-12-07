import { studentDataCategories } from './intent.js';

describe('studentDataCategories', () => {
  it('maps Arabic questions to the student data they need', () => {
    expect(studentDataCategories('ما نتائج اختباراتي؟')).toEqual([
      'performance',
    ]);
    expect(studentDataCategories('كم عدد الدروس التي أكملتها؟')).toEqual([
      'progress',
    ]);
    expect(studentDataCategories('ما نقاط ضعفي؟')).toEqual(['weakAreas']);
    expect(studentDataCategories('ما إنجازاتي؟')).toEqual(['achievements']);
  });

  it('returns several categories in a stable order', () => {
    expect(studentDataCategories('ما درجاتي ونقاط ضعفي وإنجازاتي؟')).toEqual([
      'performance',
      'weakAreas',
      'achievements',
    ]);
  });

  it('returns nothing for a curriculum-only question', () => {
    expect(studentDataCategories('ما إعراب الفاعل؟')).toEqual([]);
  });
});
