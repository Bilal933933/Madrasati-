import type { RagService } from '../../../shared/knowledge/rag.service.js';
import type { ContextService } from '../../../shared/student-context/context.service.js';
import type { StudentProfileContext } from '../../../shared/student-context/context.types.js';
import { formatCurriculumContext } from './curriculum.formatter.js';
import { studentDataCategories } from './intent.js';
import { formatStudentProfile } from './profile.formatter.js';
import { formatStudentQuestionData } from './question-data.formatter.js';

export interface SessionContextDeps {
  contextService: ContextService;
  rag: RagService;
}

export interface SessionPromptInput {
  userId?: number;
  text: string;
  onStatus?: (status: 'searching_knowledge' | 'generating') => void;
}

export interface SessionPromptTarget {
  studentProfile: StudentProfileContext | null;
  studentContextSent: boolean;
}

/**
 * يبني نص الدور كاملًا: الملف الأساسي مرة واحدة، بيانات السؤال عند الحاجة،
 * نافذة المنهج المسترجعة، ثم سؤال الطالب. لا يعرف DSH ولا الطابور.
 */
export async function buildSessionPrompt(
  input: SessionPromptInput,
  entry: SessionPromptTarget,
  deps: SessionContextDeps,
): Promise<string> {
  if (input.userId === undefined) {
    input.onStatus?.('generating');
    return input.text;
  }

  input.onStatus?.('searching_knowledge');
  const userId = input.userId;
  const profile =
    entry.studentProfile ??
    (await deps.contextService.getStudentProfileContext(userId));
  entry.studentProfile = profile;

  const categories = studentDataCategories(input.text);
  const [rag, studentData] = await Promise.all([
    deps.rag.retrieve(input.text, {
      subjectId: profile.placement.currentSubjectId,
      gradeId: profile.placement.gradeId,
    }),
    Promise.all(
      categories.map((category) =>
        deps.contextService.getStudentQuestionData(userId, category),
      ),
    ),
  ]);

  input.onStatus?.('generating');
  const profileContext = entry.studentContextSent
    ? ''
    : formatStudentProfile(profile);
  return [
    profileContext,
    formatStudentQuestionData(studentData),
    formatCurriculumContext(rag.contentWindow),
    `سؤال الطالب:\n${input.text}`,
  ]
    .filter(Boolean)
    .join('\n\n');
}
