import { AgentChatService } from './agent-chat.service.js';
import type {
  AgentRuntimeService,
  RuntimePromptInput,
} from './agent-runtime.service.js';
import type { ThreadsService } from '../../shared/threads/threads.service.js';
import { AppError } from '../../shared/common/errors/app-error.js';
import { ErrorCode } from '../../shared/common/errors/error-codes.js';
import type { DshSessionEvent } from './dsh-session.js';

function service(
  options: {
    title?: string | null;
    fail?: Error;
    onPrompt?: (input: RuntimePromptInput) => void;
  } = {},
) {
  const calls: string[] = [];
  const threads = {
    findOwnedThread: jest.fn(() => {
      calls.push('ownership');
      return Promise.resolve({ id: 1n, title: options.title ?? null });
    }),
    setTitleFromQuestion: jest.fn(() => {
      calls.push('title');
      return Promise.resolve();
    }),
    saveMessage: jest.fn(
      (_threadId: number, sender: string, _kind: string, content: string) => {
        calls.push(`save:${sender}:${content}`);
        return Promise.resolve({});
      },
    ),
  };
  const runtime = {
    prompt: jest.fn((input: RuntimePromptInput) => {
      calls.push('prompt');
      options.onPrompt?.(input);
      if (options.fail !== undefined) return Promise.reject(options.fail);
      return Promise.resolve({
        reply: 'إجابة',
        sessionId: 'thread-1',
        resumed: false,
      });
    }),
  };
  const instance = new AgentChatService(
    runtime as unknown as AgentRuntimeService,
    threads as unknown as ThreadsService,
  );
  return { instance, calls, threads, runtime };
}

function assistant(text: string): DshSessionEvent {
  return {
    type: 'assistant/message',
    data: {
      turn: 1,
      step: 1,
      message: { role: 'assistant', content: [{ type: 'text', text }] },
    },
  };
}

describe('AgentChatService', () => {
  it('checks ownership, titles the thread, saves the question, then saves the reply', async () => {
    const { instance, calls } = service();

    await instance.ask({ userId: 1, threadId: 1, question: 'ما هو الضمير؟' });

    expect(calls).toEqual([
      'ownership',
      'title',
      'save:USER:ما هو الضمير؟',
      'prompt',
      'save:ASSISTANT:إجابة',
    ]);
  });

  it('keeps the existing thread title', async () => {
    const { instance, calls } = service({ title: 'عنوان سابق' });

    await instance.ask({ userId: 1, threadId: 1, question: 'سؤال جديد' });

    expect(calls).not.toContain('title');
  });

  it('passes the student and question to the runtime', async () => {
    const { instance, runtime } = service();

    await instance.ask({ userId: 7, threadId: 3, question: 'سؤالي' });

    expect(runtime.prompt).toHaveBeenCalledWith(
      expect.objectContaining({ threadId: 3, userId: 7, text: 'سؤالي' }),
    );
  });

  it('persists the text the student actually saw, not the final step only', async () => {
    const { instance, calls } = service({
      onPrompt: (input) => {
        input.onEvent?.(assistant('جزء '));
        input.onEvent?.(assistant('كامل'));
      },
    });

    await instance.ask({ userId: 1, threadId: 1, question: 'سؤال' });

    expect(calls).toContain('save:ASSISTANT:جزء كامل');
  });

  it('does not save an assistant reply when the turn fails', async () => {
    const failure = new AppError({
      code: ErrorCode.AI_UPSTREAM,
      status: 502,
      userMessage: 'فشل الرد.',
    });
    const { instance, calls } = service({ fail: failure });

    await expect(
      instance.ask({ userId: 1, threadId: 1, question: 'سؤال' }),
    ).rejects.toBe(failure);
    expect(calls.some((call) => call.startsWith('save:ASSISTANT'))).toBe(false);
  });
});
