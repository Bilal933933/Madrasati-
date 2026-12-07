import { ExecutionContext, Module } from '@nestjs/common';
import { ConfigModule } from '@nestjs/config';
import { APP_FILTER, APP_GUARD } from '@nestjs/core';
import { ThrottlerGuard, ThrottlerModule } from '@nestjs/throttler';
import { AiModule } from '../shared/ai/ai.module.js';
import { AuthModule } from '../shared/auth/auth.module.js';
import { ChatModule } from './chat/chat.module.js';
import { LoggerModule } from '../shared/common/logger/logger.module.js';
import { GlobalExceptionFilter } from '../shared/common/errors/global-exception.filter.js';
import { ExamModule } from '../shared/exam/exam.module.js';
import { KnowledgeModule } from '../shared/knowledge/knowledge.module.js';
import { PrismaModule } from '../shared/prisma/prisma.module.js';
import { StudentContextModule } from '../shared/student-context/student-context.module.js';
import { ThreadsModule } from '../shared/threads/threads.module.js';

/**
 * حزمة الإصدار الأول (v1) — المساعد القديم فوق النواة المشتركة في `src/shared`.
 * تُسجَّل وحدها عندما يكون ACTIVE_ASSISTANT = chat/v1.
 */
@Module({
  imports: [
    LoggerModule,
    ConfigModule.forRoot({ isGlobal: true }),
    ThrottlerModule.forRoot({
      throttlers: [{ name: 'default', ttl: 60_000, limit: 100 }],
      // ThrottlerGuard مخصص HTTP — نتخطاه للـ WebSocket حتى لا يكسر الدردشة
      // (حارس الـ WS الحقيقي هو assertWithinLimit في ChatService).
      skipIf: (context: ExecutionContext) => context.getType() === 'ws',
    }),
    PrismaModule,
    AuthModule,
    StudentContextModule,
    KnowledgeModule,
    AiModule,
    ChatModule,
    ThreadsModule,
    ExamModule,
  ],
  providers: [
    {
      provide: APP_FILTER,
      useClass: GlobalExceptionFilter,
    },
    {
      provide: APP_GUARD,
      useClass: ThrottlerGuard,
    },
  ],
})
export class V1Module {}
