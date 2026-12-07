import { AgentRuntimeController } from './agent-runtime.controller.js';
import type { AgentChatService } from './agent-chat.service.js';
import type {
  AgentRuntimeMetrics,
  AgentRuntimeService,
} from './agent-runtime.service.js';
import { AppError } from '../../shared/common/errors/app-error.js';
import { ErrorCode } from '../../shared/common/errors/error-codes.js';

const metrics: AgentRuntimeMetrics = {
  enabled: true,
  draining: false,
  sessions: { live: 1, busy: 0, max: 4 },
  queue: { active: 0, waiting: 0, limit: 64, oldestWaitMs: 0 },
  totals: {
    prompts: 2,
    completed: 2,
    failed: 0,
    rejected: 0,
    timedOut: 0,
    sessionsCreated: 1,
    sessionsEvicted: 0,
    modelFallbacks: 0,
  },
  latencyMs: { promptAverage: 1200, queueWaitAverage: 5 },
  uptimeMs: 60_000,
};

function controller(options: { fail?: Error } = {}) {
  const chat = {
    ask: jest.fn(() => {
      if (options.fail !== undefined) return Promise.reject(options.fail);
      return Promise.resolve({
        reply: 'إجابة',
        sessionId: 'thread-1',
        resumed: false,
      });
    }),
  };
  const runtime = { metrics: jest.fn(() => metrics) };
  const instance = new AgentRuntimeController(
    chat as unknown as AgentChatService,
    runtime as unknown as AgentRuntimeService,
  );
  return { instance, chat, runtime };
}

describe('AgentRuntimeController', () => {
  it('delegates the prompt to the shared chat use case', async () => {
    const { instance, chat } = controller();

    await expect(
      instance.prompt({ user: { userId: 1, role: 'student' } } as never, 3, {
        text: 'سؤال',
      }),
    ).resolves.toEqual({
      reply: 'إجابة',
      sessionId: 'thread-1',
      resumed: false,
    });
    expect(chat.ask).toHaveBeenCalledWith({
      userId: 1,
      threadId: 3,
      question: 'سؤال',
    });
  });

  it('propagates ownership and runtime failures to the global filter', async () => {
    const notFound = new AppError({
      code: ErrorCode.NOT_FOUND,
      status: 404,
      userMessage: 'لا يوجد محادثة بهذا المعرف.',
    });
    const { instance, chat } = controller({ fail: notFound });

    await expect(
      instance.prompt({ user: { userId: 1, role: 'student' } } as never, 2, {
        text: 'سؤال',
      }),
    ).rejects.toBe(notFound);
    expect(chat.ask).toHaveBeenCalledTimes(1);
  });

  it('exposes the aggregate runtime metrics', () => {
    const { instance, runtime } = controller();

    expect(instance.metrics()).toBe(metrics);
    expect(runtime.metrics).toHaveBeenCalledTimes(1);
  });
});
