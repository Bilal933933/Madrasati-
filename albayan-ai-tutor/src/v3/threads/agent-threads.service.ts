import { Injectable } from '@nestjs/common';
import { randomUUID } from 'node:crypto';
import { ThreadsService } from '../../shared/threads/threads.service.js';
import { PrismaService } from '../../shared/prisma/prisma.service.js';
import { AgentRuntimeService } from '../agent/agent-runtime.service.js';
import { AgentBridgeClient } from '../agent/agent-bridge.client.js';
import { sessionIdForThread } from '../agent/session-id.js';

/**
 * إضافة الوكيل إلى دورة حياة المحادثة، دون لمس النواة المشتركة:
 * الحذف يجب أن يُسكت عملية DSH أولًا (وإلا بقي `session.lock` ومنع الجسر)،
 * ثم يحذف الملفات قبل الصف حتى لا يبقى نص الطالب بلا مرجع.
 */
@Injectable()
export class AgentThreadsService extends ThreadsService {
  constructor(
    prisma: PrismaService,
    private readonly bridge: AgentBridgeClient,
    private readonly agentRuntime: AgentRuntimeService,
  ) {
    super(prisma);
  }

  override async deleteThread(threadId: number, userId: number): Promise<void> {
    // الملكية أولًا: لا تُمسّ ملفات جلسة قبل التحقق من صاحب المحادثة.
    await this.findOwnedThread(threadId, userId);

    await this.agentRuntime.stop(threadId);
    await this.bridge.deleteSession({
      sessionId: sessionIdForThread(threadId),
      studentId: userId,
      requestId: randomUUID(),
    });

    await super.deleteThread(threadId, userId);
  }
}
