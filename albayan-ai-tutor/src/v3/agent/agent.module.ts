import { Module } from '@nestjs/common';
import { KnowledgeModule } from '../../shared/knowledge/knowledge.module.js';
import { StudentContextModule } from '../../shared/student-context/student-context.module.js';
import { AgentBridgeClient } from './agent-bridge.client.js';
import { AgentRuntimeService } from './agent-runtime.service.js';
import { UserQuestionBroker } from './user-question-broker.js';

@Module({
  imports: [KnowledgeModule, StudentContextModule],
  providers: [AgentBridgeClient, AgentRuntimeService, UserQuestionBroker],
  exports: [AgentBridgeClient, AgentRuntimeService, UserQuestionBroker],
})
export class AgentModule {}
