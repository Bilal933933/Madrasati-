import { Injectable } from '@nestjs/common';
import type {
  DshUserQuestionAnswer,
  DshUserQuestionRequest,
  DshUserQuestionResult,
} from './dsh-session.js';

/** مهلة جواب الطالب على `ask_user_question` قبل الإلغاء الصريح. */
export const USER_QUESTION_TIMEOUT_MS = 120_000;

interface PendingQuestion {
  connectionId: string;
  userId: number;
  threadId: number;
  request: DshUserQuestionRequest;
  resolve: (result: DshUserQuestionResult) => void;
  timer: NodeJS.Timeout;
}

export interface AskUserQuestionInput {
  connectionId: string;
  userId: number;
  threadId: number;
  request: DshUserQuestionRequest;
  /** يُستدعى عند انتهاء المهلة دون جواب، لإبلاغ الطالب. */
  onTimeout: (requestId: string) => void;
}

export interface AnswerUserQuestionInput {
  connectionId: string;
  userId: number;
  threadId: number;
  requestId: string;
  answers: DshUserQuestionAnswer[];
}

/**
 * حالة أسئلة النموذج المعلّقة، مستقلة عن Socket.IO.
 * المفتاح `requestId`، والجواب يُقبل فقط من نفس الاتصال والطالب والمحادثة.
 */
@Injectable()
export class UserQuestionBroker {
  private readonly pending = new Map<string, PendingQuestion>();

  ask(input: AskUserQuestionInput): Promise<DshUserQuestionResult> {
    const requestId = input.request.requestId;
    return new Promise<DshUserQuestionResult>((resolve) => {
      const timer = setTimeout(() => {
        this.pending.delete(requestId);
        input.onTimeout(requestId);
        resolve({ cancelled: true });
      }, USER_QUESTION_TIMEOUT_MS);
      timer.unref();

      this.pending.set(requestId, {
        connectionId: input.connectionId,
        userId: input.userId,
        threadId: input.threadId,
        request: input.request,
        resolve,
        timer,
      });
    });
  }

  /** `false` عندما لا يوجد سؤال معلّق مطابق (طلب قديم أو من جلسة أخرى). */
  answer(input: AnswerUserQuestionInput): boolean {
    const pending = this.pending.get(input.requestId);
    if (
      pending === undefined ||
      pending.connectionId !== input.connectionId ||
      pending.userId !== input.userId ||
      pending.threadId !== input.threadId
    ) {
      return false;
    }

    this.pending.delete(input.requestId);
    clearTimeout(pending.timer);

    const byId = new Map(
      input.answers.map((answer) => [answer.id, answer] as const),
    );
    // DSH يرفض أي جواب لا يغطي كل الأسئلة مرة واحدة:
    // سؤال لم يجبه الطالب يُرسل بقائمة فارغة بدل حذفه.
    const answers = pending.request.questions.map((question) => {
      const answer = byId.get(question.id);
      return {
        id: question.id,
        selected: answer?.selected.slice(0, 20) ?? [],
        ...(answer?.custom === undefined ? {} : { custom: answer.custom }),
      };
    });

    const answered = answers.some(
      (answer) => answer.selected.length > 0 || answer.custom !== undefined,
    );
    pending.resolve(answered ? { answers } : { cancelled: true });
    return true;
  }

  cancel(requestId: string): void {
    const pending = this.pending.get(requestId);
    if (pending === undefined) return;
    this.pending.delete(requestId);
    clearTimeout(pending.timer);
    pending.resolve({ cancelled: true });
  }

  /** انقطاع العميل يُلغي كل أسئلته المعلّقة فلا يبقى النموذج منتظرًا. */
  cancelConnection(connectionId: string): void {
    for (const [requestId, pending] of this.pending) {
      if (pending.connectionId !== connectionId) continue;
      this.pending.delete(requestId);
      clearTimeout(pending.timer);
      pending.resolve({ cancelled: true });
    }
  }
}
