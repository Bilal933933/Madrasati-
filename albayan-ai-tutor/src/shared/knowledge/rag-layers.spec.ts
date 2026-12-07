import type { Chunk } from './chunker.js';
import type {
  BookSection,
  GeneralBookDoc,
  MarkdownDoc,
  MarkdownLoader,
} from './markdown-loader.js';
import { Layer2Builder, type Layer2Candidate } from './rag-layer2.builder.js';
import { Layer3Builder } from './rag-layer3.builder.js';

function doc(title: string): MarkdownDoc {
  return {
    path: `textbook/prep/prep_2/اللغة العربية/${title}.md`,
    type: 'textbook',
    stageKey: 'prep',
    gradeKey: 'prep_2',
    subjectName: 'اللغة العربية',
    courseName: null,
    title,
    body: '',
    subjectId: 99,
    gradeId: 8,
  };
}

function chunk(heading: string, text: string): Chunk {
  return {
    id: 'c-001',
    heading,
    text,
    startPage: 1,
    endPage: 1,
    wordCount: text.split(/\s+/).filter(Boolean).length,
  };
}

function candidate(
  title: string,
  heading: string,
  text: string,
  score: number,
): Layer2Candidate {
  return { doc: doc(title), chunk: chunk(heading, text), score };
}

function section(id: string, title: string): BookSection {
  return { id, title, kind: 'content', page: 1, concepts: [] };
}

function generalBook(sections: BookSection[]): GeneralBookDoc {
  return {
    id: 'nahw',
    title: 'كيف تتقن النحو؟',
    author: null,
    subjectName: 'اللغة العربية',
    totalPages: 100,
    rootPath: '/books/nahw',
    subjectIds: [99],
    gradeIds: [8],
    parts: [{ file: 'part-01.md', pages: [1, 100], chapter: null, sections }],
  };
}

describe('Layer2Builder.select', () => {
  it('لا يضم مقطعًا يكرّر توكنز مقطعًا سبق ضمّه', () => {
    const builder = new Layer2Builder({} as MarkdownLoader, 10_000);
    const candidates = [
      candidate('درس المبتدأ', 'المبتدأ', 'المبتدأ اسم مرفوع.', 9),
      candidate('درس المبتدأ 2', 'المبتدأ', 'المبتدأ اسم مرفوع أيضًا.', 8),
      candidate('درس المبتدأ 3', 'المبتدأ', 'المبتدأ دائمًا مرفوع.', 7),
    ];

    const block = builder.select(candidates, ['المبتدأ'], '');

    expect(block.match(/^### /gm)).toHaveLength(1);
    expect(block).toContain('المبتدأ اسم مرفوع.');
  });

  it('يرفض المقطع الأكبر من الميزانية كاملًا ويقبل ما يتسع له', () => {
    const builder = new Layer2Builder({} as MarkdownLoader, 400);
    const candidates = [
      candidate('درس ضخم', 'المبتدأ', `المبتدأ ${'كلمة '.repeat(200)}`, 9),
      candidate('درس الخبر', 'الخبر', 'الخبر يتمم معنى المبتدأ.', 1),
    ];

    const block = builder.select(candidates, ['المبتدأ', 'الخبر'], '');

    expect(block).not.toContain('كلمة');
    expect(block).toContain('الخبر يتمم معنى المبتدأ.');
  });
});

describe('Layer3Builder.build', () => {
  const opts = { subjectId: 99, gradeId: 8 };
  const weights = new Map([
    ['المبتدأ', 1],
    ['الخبر', 1],
  ]);

  function loaderMock(
    book: GeneralBookDoc,
    texts: Record<string, string>,
  ): MarkdownLoader {
    return {
      matchingGeneral: jest.fn().mockReturnValue([book]),
      readSection: jest.fn(
        (_book: GeneralBookDoc, sec: BookSection) => texts[sec.id] ?? '',
      ),
    } as unknown as MarkdownLoader;
  }

  it('لا يقرأ قسمًا يكرّر توكنز قسمًا سبق ضمّه', () => {
    const book = generalBook([
      section('s1', 'المبتدأ'),
      section('s2', 'المبتدأ'),
      section('s3', 'الخبر'),
    ]);
    const texts = {
      s1: 'المبتدأ اسم مرفوع يقع أول الجملة.',
      s2: 'المبتدأ مرفوع دائمًا.',
      s3: 'الخبر يتمم معنى المبتدأ.',
    };
    const builder = new Layer3Builder(loaderMock(book, texts), 10_000);

    const block = builder.build(opts, ['المبتدأ', 'الخبر'], weights, '');

    expect(block.match(/^### /gm)).toHaveLength(2);
    expect(block).toContain('المبتدأ اسم مرفوع يقع أول الجملة.');
    expect(block).not.toContain('المبتدأ مرفوع دائمًا.');
    expect(block).toContain('الخبر يتمم معنى المبتدأ.');
  });

  it('يرفض القسم الأكبر من الميزانية كاملًا ويقبل ما يتسع له', () => {
    const book = generalBook([
      section('s1', 'المبتدأ'),
      section('s2', 'الخبر'),
    ]);
    const texts = {
      s1: `المبتدأ ${'كلمة '.repeat(200)}`,
      s2: 'الخبر يتمم معنى المبتدأ.',
    };
    const builder = new Layer3Builder(loaderMock(book, texts), 400);

    const block = builder.build(opts, ['المبتدأ', 'الخبر'], weights, '');

    expect(block).not.toContain('كلمة');
    expect(block).toContain('الخبر يتمم معنى المبتدأ.');
  });
});
