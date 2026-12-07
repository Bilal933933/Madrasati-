import { Module } from '@nestjs/common';
import { AiModule } from '../../shared/ai/ai.module.js';
import { KnowledgeModule } from '../../shared/knowledge/knowledge.module.js';
import { StudentContextModule } from '../../shared/student-context/student-context.module.js';
import { ThreadsModule } from '../../shared/threads/threads.module.js';
import { ChatGateway } from './chat.gateway.js';
import { ChatService } from './chat.service.js';

@Module({
  imports: [StudentContextModule, KnowledgeModule, AiModule, ThreadsModule],
  providers: [ChatService, ChatGateway],
  exports: [ChatService],
})
export class ChatModule {}
