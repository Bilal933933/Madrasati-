import { Module } from '@nestjs/common';
import { AiModule } from '../shared/ai/ai.module.js';
import { ExamModule } from '../shared/exam/exam.module.js';
import { KnowledgeModule } from '../shared/knowledge/knowledge.module.js';
import { StudentContextModule } from '../shared/student-context/student-context.module.js';
import { AgentChatGateway } from './agent/agent-chat.gateway.js';
import { AgentChatService } from './agent/agent-chat.service.js';
import { AgentModule } from './agent/agent.module.js';
import { AgentRuntimeController } from './agent/agent-runtime.controller.js';
import { AgentThreadsModule } from './threads/agent-threads.module.js';

/**
 * حزمة الإصدار الثالث (v3) — وكيل DSH.
 * تضيف نطاق Socket المستقل `agent` ومسار REST، وتستخدم نطاقات `shared`.
 * البنية التحتية (Logger/Config/Throttler/Prisma/Auth) تُوفّرها `AppModule`.
 */
@Module({
  imports: [
    StudentContextModule,
    KnowledgeModule,
    AiModule,
    AgentModule,
    AgentThreadsModule,
    ExamModule,
  ],
  controllers: [AgentRuntimeController],
  providers: [AgentChatGateway, AgentChatService],
})
export class V3Module {}
