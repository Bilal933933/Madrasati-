import { Module } from '@nestjs/common';
import { AiAdminGuard } from '../../shared/auth/ai-admin.guard.js';
import { AdminAiThreadsController } from '../../shared/threads/admin-threads.controller.js';
import { AdminThreadsService } from '../../shared/threads/admin-threads.service.js';
import { ThreadsController } from '../../shared/threads/threads.controller.js';
import { ThreadsService } from '../../shared/threads/threads.service.js';
import { AgentModule } from '../agent/agent.module.js';
import { AgentThreadsService } from './agent-threads.service.js';

/**
 * نسخة v3 من وحدة المحادثات: نفس المتحكمات والخدمات من `shared`،
 * لكن `ThreadsService` يُقدَّم عبر `AgentThreadsService` ليضيف تنظيف جلسة DSH عند الحذف.
 * الحزمة الفعّالة v3 وحدها، فلا تعارض مسارات.
 */
@Module({
  imports: [AgentModule],
  controllers: [ThreadsController, AdminAiThreadsController],
  providers: [
    AgentThreadsService,
    { provide: ThreadsService, useExisting: AgentThreadsService },
    AdminThreadsService,
    AiAdminGuard,
  ],
  exports: [ThreadsService],
})
export class AgentThreadsModule {}
