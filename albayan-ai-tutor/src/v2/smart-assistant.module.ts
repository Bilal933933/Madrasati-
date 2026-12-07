import { Module } from '@nestjs/common';
import { AiModule } from '../shared/ai/ai.module.js';
import { KnowledgeModule } from '../shared/knowledge/knowledge.module.js';
import { StudentContextModule } from '../shared/student-context/student-context.module.js';
import { ThreadsModule } from '../shared/threads/threads.module.js';
import { SmartAssistantController } from './smart-assistant.controller.js';
import { SmartAssistantGateway } from './smart-assistant.gateway.js';
import { SmartAssistantService } from './smart-assistant.service.js';

/**
 * موديول المساعد الثاني (v2) — ملفاته الخاصة فقط، والبنية المشتركة من `src/shared`.
 * يُسجَّل داخل v2.module (حزمة الإصدار) لا في الرئيسي مباشرة.
 */
@Module({
  imports: [StudentContextModule, KnowledgeModule, AiModule, ThreadsModule],
  controllers: [SmartAssistantController],
  providers: [SmartAssistantService, SmartAssistantGateway],
  exports: [SmartAssistantService],
})
export class SmartAssistantModule {}
