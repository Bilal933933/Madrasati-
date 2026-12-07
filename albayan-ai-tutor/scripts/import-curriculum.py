#!/usr/bin/env python3
"""يستورد كتب المنهج من مساحة العمل إلى content/ بصيغة يقرأها MarkdownLoader.

المصدر (قراءة فقط): /home/bilalsame/Data/heard/dsh-experiment/workspace
  - output/<book>/page_NNN.md
  - meta/catalog.yaml
  - meta/books/<id>/toc.yaml

المخرج: albayan-ai-tutor/content.next/{textbook,references}/...
المراجع العامة: references/general/<book>/{metadata.json,part-NN.md}
"""

import json
import re
import shutil
import sys
from pathlib import Path

import yaml

WORKSPACE = Path('/home/bilalsame/Data/heard/dsh-experiment/workspace')
PROJECT = Path(__file__).resolve().parents[1]
TARGET = PROJECT / 'content.next'

MAX_CHARS = 7000
MIN_CHARS = 250

ORDINALS = {
    'الأول': 1,
    'الثاني': 2,
    'الثالث': 3,
    'الرابع': 4,
    'الخامس': 5,
    'السادس': 6,
}
STAGE_KEYS = {'الابتدائي': 'primary', 'الإعدادي': 'prep', 'الثانوي': 'secondary'}

GRADE_RE = re.compile(
    r'الصف\s+(الأول|الثاني|الثالث|الرابع|الخامس|السادس)\s+(الابتدائي|الإعدادي|الثانوي)'
)

# مادة الفهرس ← (اسم المادة في قاعدة البيانات، المسار الفرعي أو None)
SUBJECT_MAP = [
    ('اللغة العربية', ('اللغة العربية', None)),
    ('الرياضيات', ('الرياضيات', None)),
    ('العلوم', ('العلوم', None)),
    ('الدراسات الاجتماعية', ('الدراسات الاجتماعية', None)),
    ('التربية الدينية', ('التربية الدينية', None)),
    ('تكنولوجيا المعلومات', ('الحاسب الآلي', None)),
    ('مهارات الصناعة', ('المهارات المهنية', 'مهارات الصناعة')),
    ('مهارات الزراعة', ('المهارات المهنية', 'مهارات الزراعة')),
    ('مهارات إدارة الأسرة', ('المهارات المهنية', 'مهارات إدارة الأسرة')),
]


def grade_of(title: str) -> tuple[str, str] | None:
    m = GRADE_RE.search(title)
    if m is None:
        return None
    stage = STAGE_KEYS[m.group(2)]
    return stage, f'{stage}_{ORDINALS[m.group(1)]}'


def subject_of(catalog_subject: str) -> tuple[str, str | None] | None:
    for prefix, mapped in SUBJECT_MAP:
        if catalog_subject.startswith(prefix):
            return mapped
    return None


def clean(text: str) -> str:
    lines = []
    for line in text.splitlines():
        stripped = line.strip()
        if stripped == '':
            lines.append('')
            continue
        if re.fullmatch(r'[\d٠-٩]{1,4}', stripped):
            continue
        if len(stripped) <= 60 and re.search(r'\|\s*[\d٠-٩]+\s*$', stripped):
            continue
        lines.append(line.rstrip())
    joined = '\n'.join(lines)
    return re.sub(r'\n{3,}', '\n\n', joined).strip()


def slug(text: str) -> str:
    text = re.sub(r'[^\w\s\u0600-\u06FF-]', ' ', text)
    text = re.sub(r'\s+', '-', text.strip())
    return text[:50] or 'part'


def chunks_of(pages: list[tuple[int, str]]) -> list[str]:
    chunks: list[str] = []
    current: list[str] = []
    size = 0
    for number, text in pages:
        block = f'<!-- page:{number} -->\n{text}'
        if current and size + len(block) > MAX_CHARS:
            chunks.append('\n\n'.join(current))
            current, size = [], 0
        current.append(block)
        size += len(block) + 2
    if current:
        chunks.append('\n\n'.join(current))
    return chunks


def general_chunks_of(pages: list[tuple[int, str]]) -> list[list[tuple[int, str]]]:
    chunks: list[list[tuple[int, str]]] = []
    current: list[tuple[int, str]] = []
    size = 0
    for number, text in pages:
        block = f'## صفحة {number}\n\n{text}'
        if current and size + len(block) > MAX_CHARS:
            chunks.append(current)
            current, size = [], 0
        current.append((number, text))
        size += len(block) + 2
    if current:
        chunks.append(current)
    return chunks


def general_section(
    book_id: str, title: str, chapters: list[dict], page: int
) -> dict:
    chapter = next(
        (
            item
            for item in chapters
            if int(item.get('from') or 1) <= page <= int(item.get('to') or page)
        ),
        None,
    )
    if chapter is None:
        return {
            'id': f'{book_id}-p{page:03d}',
            'title': title,
            'kind': 'content',
            'page': page,
            'concepts': [],
        }

    active_topic = None
    for topic in chapter.get('topics') or []:
        topic_page = int(topic.get('page') or 0)
        if topic_page <= page and (
            active_topic is None
            or topic_page > int(active_topic.get('page') or 0)
        ):
            active_topic = topic

    concepts = list(
        dict.fromkeys(
            (chapter.get('keywords') or [])
            + ((active_topic or {}).get('keywords') or [])
        )
    )
    return {
        'id': f'{book_id}-p{page:03d}',
        'title': (active_topic or {}).get('title') or chapter.get('title') or title,
        'kind': 'content',
        'page': page,
        'concepts': concepts,
    }


def write_general_reference(
    out_dir: Path,
    book: dict,
    toc: dict,
    page_cache: dict[int, str],
) -> tuple[int, int]:
    book_id = book['id']
    title = book['title']
    chapters = toc.get('chapters') or []
    pages = [(number, text) for number, text in sorted(page_cache.items()) if text]
    parts = []
    total_chars = 0

    for index, chunk in enumerate(general_chunks_of(pages), start=1):
        filename = f'part-{index:02d}.md'
        first_page, last_page = chunk[0][0], chunk[-1][0]
        lines = [f'# {title} — الجزء {index} (صفحات {first_page}-{last_page})', '']
        for number, text in chunk:
            lines.extend([f'## صفحة {number}', '', text, ''])
            total_chars += len(text)

        (out_dir / filename).write_text(
            '\n'.join(lines).rstrip() + '\n', encoding='utf-8'
        )
        parts.append(
            {
                'file': filename,
                'pages': [first_page, last_page],
                'chapter': None,
                'sections': [
                    general_section(book_id, title, chapters, number)
                    for number, _ in chunk
                ],
            }
        )

    total_pages = book.get('pages_total')
    if not isinstance(total_pages, int):
        total_pages = max(page_cache, default=0)

    metadata = {
        'id': book_id,
        'title': title,
        'author': book.get('author'),
        'publisher': book.get('publisher'),
        'stage': 'general',
        'subject': 'اللغة العربية',
        'branch': book.get('subject') or 'اللغة العربية',
        'total_pages': total_pages,
        'parts': parts,
    }
    (out_dir / 'metadata.json').write_text(
        json.dumps(metadata, ensure_ascii=False, indent=2) + '\n',
        encoding='utf-8',
    )
    return len(parts), total_chars


def front_matter(fields: dict[str, str]) -> str:
    lines = ['---']
    for key, value in fields.items():
        escaped = value.replace('"', '\\"')
        lines.append(f'{key}: "{escaped}"')
    lines.append('---')
    return '\n'.join(lines)


def main() -> int:
    catalog_path = WORKSPACE / 'meta' / 'catalog.yaml'
    catalog = yaml.safe_load(catalog_path.read_text(encoding='utf-8-sig'))
    books = catalog['books']

    if TARGET.exists():
        shutil.rmtree(TARGET)
    (TARGET / '_meta').mkdir(parents=True)

    imported = []
    skipped = []
    total_files = 0
    total_chars = 0

    for book in books:
        book_id = book.get('id') or ''
        title = book.get('title') or ''
        status = book.get('status') or ''
        subject_raw = book.get('subject') or ''

        if not book_id or status != 'converted':
            skipped.append((book_id, 'غير محوّل'))
            continue

        grade = grade_of(title)
        subject = subject_of(subject_raw)
        toc_path = WORKSPACE / 'meta' / 'books' / book_id / 'toc.yaml'
        text_dir = WORKSPACE / (book.get('text_dir') or '')

        if grade is not None and subject is None:
            skipped.append((book_id, f'مادة غير مدعومة: {subject_raw[:40]}'))
            continue
        if not toc_path.exists():
            skipped.append((book_id, 'بلا toc.yaml'))
            continue
        if not text_dir.is_dir():
            skipped.append((book_id, 'مجلد النص مفقود'))
            continue

        toc = yaml.safe_load(toc_path.read_text(encoding='utf-8-sig'))
        pages_available = sorted(
            int(m.group(1))
            for m in (re.match(r'page_(\d+)\.md$', p.name) for p in text_dir.glob('page_*.md'))
            if m
        )
        if not pages_available:
            skipped.append((book_id, 'لا صفحات نصية'))
            continue
        highest = pages_available[-1]
        page_cache = {
            n: clean(
                (text_dir / f'page_{n:03d}.md').read_text(encoding='utf-8')
            )
            for n in pages_available
        }

        if grade is None:
            stage, grade_key = 'general', 'general'
            subject_name, course = 'اللغة العربية', None
            doc_type = 'references'
        else:
            stage, grade_key = grade
            subject_name, course = subject
            doc_type = 'references' if book_id.startswith('adwaa_') else 'textbook'

        if grade is None:
            out_dir = TARGET / 'references' / 'general' / book_id
        else:
            out_dir = TARGET / doc_type / stage / grade_key / subject_name
            if course:
                out_dir = out_dir / course
            out_dir = out_dir / book_id
        out_dir.mkdir(parents=True, exist_ok=True)

        if grade is None:
            written, general_chars = write_general_reference(
                out_dir, book, toc, page_cache
            )
            total_chars += general_chars
        else:
            written = 0
            for index, chapter in enumerate(toc.get('chapters') or [], start=1):
                start = max(1, int(chapter.get('from') or 1))
                end = min(highest, int(chapter.get('to') or highest))
                if end < start:
                    continue
                pages = [
                    (n, page_cache[n])
                    for n in range(start, end + 1)
                    if n in page_cache and page_cache[n]
                ]
                if not pages:
                    continue

                for part, body in enumerate(chunks_of(pages), start=1):
                    if len(body) < MIN_CHARS:
                        continue
                    name = (
                        f'{index:02d}-{part:02d}-'
                        f'{slug(chapter.get("title") or "فصل")}.md'
                    )
                    header = front_matter(
                        {
                            'title': f'{chapter.get("title") or "فصل"} — جزء {part}',
                            'book': book_id,
                            'book_title': title,
                            'grade': grade_key,
                            'subject': subject_name,
                            'term': '1',
                            'type': 'textbook' if doc_type == 'textbook' else 'reference',
                            'pages': f'{start}-{end}',
                        }
                    )
                    (out_dir / name).write_text(
                        f'{header}\n\n{body}\n', encoding='utf-8'
                    )
                    written += 1
                    total_chars += len(body)

        if written == 0:
            shutil.rmtree(out_dir, ignore_errors=True)
            skipped.append((book_id, 'لا فصول صالحة'))
            continue

        meta_dir = TARGET / '_meta' / 'books' / book_id
        meta_dir.mkdir(parents=True, exist_ok=True)
        shutil.copy2(toc_path, meta_dir / 'toc.yaml')
        imported.append((book_id, doc_type, grade_key, subject_name, written))
        total_files += written

    shutil.copy2(catalog_path, TARGET / '_meta' / 'catalog.yaml')

    print(f'كتب مستوردة: {len(imported)}')
    print(f'ملفات: {total_files}  حروف: {total_chars:,}')
    for row in imported:
        print('  +', *row)
    print(f'\nمستبعدة: {len(skipped)}')
    for book_id, reason in skipped:
        print('  -', book_id or '?', reason)
    return 0


if __name__ == '__main__':
    sys.exit(main())
