import { AgentChatGateway } from './agent-chat.gateway.js';
import { AgentChatService } from './agent-chat.service.js';
import { UserQuestionBroker } from './user-question-broker.js';
import type {
  AgentRuntimeService,
  RuntimePromptInput,
} from './agent-runtime.service.js';
import type { DshSessionEvent } from './dsh-session.js';
import type { ThreadsService } from '../../shared/threads/threads.service.js';
import type { LoggerService } from '../../shared/common/logger/logger.service.js';
import { AppError } from '../../shared/common/errors/app-error.js';
import { ErrorCode } from '../../shared/common/errors/error-codes.js';

function socket(userId = 1, id = 'sock-1') {
  return {
    id,
    data: { userId },
    emit: jest.fn(),
  };
}

function gateway(
  options: {
    events?: DshSessionEvent[];
    reply?: string;
    fail?: Error;
  } = {},
) {
  const calls: string[] = [];
  const threads = {
    findOwnedThread: jest.fn(() => {
      calls.push('ownership');
      return Promise.resolve({ id: 1n, title: 'عنوان' });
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
      input.onStatus?.('generating');
      for (const event of options.events ?? []) input.onEvent?.(event);
      if (options.fail !== undefined) throw options.fail;
      return Promise.resolve({
        reply: options.reply ?? 'إجابة',
        sessionId: 'thread-1',
        resumed: false,
      });
    }),
  };
  const logger = {
    debug: jest.fn(),
    info: jest.fn(),
    error: jest.fn(),
  };
  const instance = new AgentChatGateway(
    new AgentChatService(
      runtime as unknown as AgentRuntimeService,
      threads as unknown as ThreadsService,
    ),
    new UserQuestionBroker(),
    logger as unknown as LoggerService,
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

const QUESTION = { threadId: 1, question: 'ما هو الضمير؟' };

describe('AgentChatGateway', () => {
  it('streams assistant steps and persists exactly what the student saw', async () => {
    const { instance, calls, threads } = gateway({
      events: [
        { type: 'turn/start', data: { turn: 1 } },
        assistant('الضمير '),
        assistant('هو اسم.'),
      ],
    });
    const client = socket();

    await instance.handleQuestion(QUESTION, client as never);

    expect(calls).toEqual([
      'ownership',
      'save:USER:ما هو الضمير؟',
      'prompt',
      'save:ASSISTANT:الضمير هو اسم.',
    ]);
    expect(client.emit).toHaveBeenCalledWith(
      'status',
      expect.objectContaining({ status: 'generating' }),
    );
    expect(client.emit).toHaveBeenCalledWith('response-chunk', {
      chunk: 'الضمير ',
    });
    expect(client.emit).toHaveBeenCalledWith('response-chunk', {
      chunk: 'هو اسم.',
    });
    expect(client.emit).toHaveBeenLastCalledWith('response-complete', {
      success: true,
    });
    expect(threads.saveMessage).toHaveBeenCalledTimes(2);
  });

  it('falls back to the runtime reply when no assistant event was streamed', async () => {
    const { instance, calls } = gateway({ reply: 'الإجابة النهائية' });

    await instance.handleQuestion(QUESTION, socket() as never);

    expect(calls).not.toContain('save:ASSISTANT:');
    expect(calls).toContain('save:ASSISTANT:الإجابة النهائية');
  });

  it('reports a refused question without persisting an assistant reply', async () => {
    const busy = new AppError({
      code: ErrorCode.INTERNAL,
      status: 409,
      userMessage: 'المحادثة قيد الاستخدام الآن.',
    });
    const { instance, calls } = gateway({ fail: busy });
    const client = socket();

    await instance.handleQuestion(QUESTION, client as never);

    expect(calls).not.toContain('save:ASSISTANT:');
    expect(client.emit).toHaveBeenCalledWith(
      'error',
      expect.objectContaining({
        statusCode: 409,
        message: 'المحادثة قيد الاستخدام الآن.',
      }),
    );
    expect(client.emit).not.toHaveBeenCalledWith(
      'response-complete',
      expect.anything(),
    );
  });

  it('does not persist a partial answer when the turn fails upstream', async () => {
    const upstream = new AppError({
      code: ErrorCode.AI_UPSTREAM,
      status: 502,
      userMessage: 'تعذّر على المساعد إكمال الرد. حاول مرة أخرى.',
    });
    const { instance, calls } = gateway({
      events: [assistant('جزء من الرد')],
      fail: upstream,
    });
    const client = socket();

    await instance.handleQuestion(QUESTION, client as never);

    expect(calls.some((call) => call.startsWith('save:ASSISTANT'))).toBe(false);
    expect(client.emit).toHaveBeenCalledWith(
      'error',
      expect.objectContaining({
        statusCode: 502,
      }),
    );
    expect(client.emit).not.toHaveBeenCalledWith(
      'response-complete',
      expect.anything(),
    );
  });

  it('checks ownership before saving or prompting', async () => {
    const { instance, threads, runtime } = gateway();
    threads.findOwnedThread.mockRejectedValueOnce(
      new AppError({
        code: ErrorCode.NOT_FOUND,
        status: 404,
        userMessage: 'لا يوجد محادثة بهذا المعرف.',
      }),
    );

    const client = socket();
    await instance.handleQuestion(QUESTION, client as never);

    expect(threads.saveMessage).not.toHaveBeenCalled();
    expect(runtime.prompt).not.toHaveBeenCalled();
    expect(client.emit).toHaveBeenCalledWith(
      'error',
      expect.objectContaining({ statusCode: 404 }),
    );
  });

  it('surfaces tool progress as status, not as answer text', async () => {
    const { instance, calls } = gateway({
      events: [{ type: 'tool/call', data: { turn: 1, step: 1 } }],
      reply: 'بعد الأداة',
    });
    const client = socket();

    await instance.handleQuestion(QUESTION, client as never);

    expect(client.emit).toHaveBeenCalledWith(
      'status',
      expect.objectContaining({ status: 'working' }),
    );
    expect(client.emit).not.toHaveBeenCalledWith(
      'response-chunk',
      expect.anything(),
    );
    expect(calls).toContain('save:ASSISTANT:بعد الأداة');
  });
});

describe('AgentChatGateway user questions', () => {
  const ASK = {
    requestId: 'r1',
    sessionId: 'thread-1',
    questions: [
      {
        id: 'grade',
        question: 'أي صف أنت؟',
        options: [{ label: 'أول ثانوي' }, { label: 'ثاني ثانوي' }],
      },
    ],
  };

  it('asks the student and resumes the same turn with the answer', async () => {
    const { instance, runtime, threads } = gateway();
    const client = socket();
    let received: unknown;

    runtime.prompt.mockImplementation(async (input: RuntimePromptInput) => {
      received = await input.onUserQuestion?.(ASK);
      return { reply: 'تم', sessionId: 'thread-1', resumed: false };
    });

    const pending = instance.handleQuestion(QUESTION, client as never);
    await new Promise((resolve) => setImmediate(resolve));

    expect(client.emit).toHaveBeenCalledWith('user-question', {
      requestId: 'r1',
      questions: ASK.questions,
    });

    instance.handleAnswer(
      {
        requestId: 'r1',
        threadId: 1,
        answers: [{ id: 'grade', selected: ['أول ثانوي'] }],
      },
      client as never,
    );
    await pending;

    expect(received).toEqual({
      answers: [{ id: 'grade', selected: ['أول ثانوي'] }],
    });
    expect(threads.saveMessage).toHaveBeenLastCalledWith(
      1,
      'ASSISTANT',
      'text',
      'تم',
    );
  });

  it('ignores an answer for another thread and cancels the question on disconnect', async () => {
    const { instance, runtime } = gateway();
    const client = socket();
    let received: unknown;

    runtime.prompt.mockImplementation(async (input: RuntimePromptInput) => {
      received = await input.onUserQuestion?.(ASK);
      return { reply: 'تم', sessionId: 'thread-1', resumed: false };
    });

    const pending = instance.handleQuestion(QUESTION, client as never);
    await new Promise((resolve) => setImmediate(resolve));

    instance.handleAnswer(
      {
        requestId: 'r1',
        threadId: 2,
        answers: [{ id: 'grade', selected: ['أول ثانوي'] }],
      },
      client as never,
    );
    expect(received).toBeUndefined();

    instance.handleDisconnect(client as never);
    await pending;

    expect(received).toEqual({ cancelled: true });
  });

  it('ignores answers from a socket that did not ask', async () => {
    const { instance, runtime } = gateway();
    const client = socket(1, 'sock-1');
    const other = socket(1, 'sock-2');
    let received: unknown;

    runtime.prompt.mockImplementation(async (input: RuntimePromptInput) => {
      received = await input.onUserQuestion?.(ASK);
      return { reply: 'تم', sessionId: 'thread-1', resumed: false };
    });

    const pending = instance.handleQuestion(QUESTION, client as never);
    await new Promise((resolve) => setImmediate(resolve));

    instance.handleAnswer(
      {
        requestId: 'r1',
        threadId: 1,
        answers: [{ id: 'grade', selected: ['أول ثانوي'] }],
      },
      other as never,
    );
    expect(received).toBeUndefined();

    instance.handleAnswer(
      {
        requestId: 'r1',
        threadId: 1,
        answers: [{ id: 'grade', selected: ['ثاني ثانوي'] }],
      },
      client as never,
    );
    await pending;

    expect(received).toEqual({
      answers: [{ id: 'grade', selected: ['ثاني ثانوي'] }],
    });
  });

  it('normalizes a partial multi-question answer to every question id', async () => {
    const { instance, runtime } = gateway();
    const client = socket();
    let received: unknown;

    runtime.prompt.mockImplementation(async (input: RuntimePromptInput) => {
      received = await input.onUserQuestion?.({
        requestId: 'r2',
        sessionId: 'thread-1',
        questions: [
          {
            id: 'grade',
            question: 'أي صف أنت؟',
            options: [{ label: 'أول ثانوي' }],
          },
          {
            id: 'subject',
            question: 'أي مادة؟',
            options: [{ label: 'رياضيات' }],
          },
        ],
      });
      return { reply: 'تم', sessionId: 'thread-1', resumed: false };
    });

    const pending = instance.handleQuestion(QUESTION, client as never);
    await new Promise((resolve) => setImmediate(resolve));

    instance.handleAnswer(
      {
        requestId: 'r2',
        threadId: 1,
        answers: [{ id: 'grade', selected: ['أول ثانوي'] }],
      },
      client as never,
    );
    await pending;

    expect(received).toEqual({
      answers: [
        { id: 'grade', selected: ['أول ثانوي'] },
        { id: 'subject', selected: [] },
      ],
    });
  });
});
