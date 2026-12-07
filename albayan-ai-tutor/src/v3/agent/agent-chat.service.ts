import { Injectable } from '@nestjs/common';
import { ThreadsService } from '../../shared/threads/threads.service.js';
import { AgentRuntimeService } from './agent-runtime.service.js';
import {
  assistantTextOf,
  type DshSessionEvent,
  type DshUserQuestionRequest,
  type DshUserQuestionResult,
} from './dsh-session.js';

export interface AgentAskInput {
  userId: number;
  threadId: number;
  question: string;
  onStatus?: (status: 'searching_knowledge' | 'generating') => void;
  onEvent?: (event: DshSessionEvent) => void;
  onUserQuestion?: (
    request: DshUserQuestionRequest,
  ) => Promise<DshUserQuestionResult>;
}

export interface AgentAnswer {
  reply: string;
  sessionId: string;
  resumed: boolean;
}

/**
 * حالة الاستخدام الواحدة للدردشة، مشتركة بين WebSocket وREST:
 * ملكية المحادثة ← عنوان الجلسة ← حفظ السؤال ← الدور ← حفظ ما رآه الطالب.
 * النقل (Socket أو HTTP) يوفّر المستمعين فقط، ولا يعرف الحفظ ولا السياسة.
 */
@Injectable()
export class AgentChatService {
  constructor(
    private readonly runtime: AgentRuntimeService,
    private readonly threads: ThreadsService,
  ) {}

  async ask(input: AgentAskInput): Promise<AgentAnswer> {
    const { userId, threadId, question } = input;
    const thread = await this.threads.findOwnedThread(threadId, userId);

    if (!thread.title) {
      await this.threads.setTitleFromQuestion(threadId, question);
    }
    await this.threads.saveMessage(threadId, 'USER', 'text', question);

    let streamed = '';
    const onEvent = (event: DshSessionEvent): void => {
      streamed += assistantTextOf(event);
      input.onEvent?.(event);
    };

    const result = await this.runtime.prompt({
      threadId,
      userId,
      text: question,
      onStatus: input.onStatus,
      onEvent,
      onUserQuestion: input.onUserQuestion,
    });

    const reply = streamed === '' ? result.reply : streamed;
    await this.threads.saveMessage(threadId, 'ASSISTANT', 'text', reply);

    return {
      reply,
      sessionId: result.sessionId,
      resumed: result.resumed,
    };
  }
}
