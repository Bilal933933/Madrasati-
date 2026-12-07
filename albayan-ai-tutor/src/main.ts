import { NestFactory } from '@nestjs/core';
import { NestExpressApplication } from '@nestjs/platform-express';
import helmet from 'helmet';
import { AppModule } from './app.module.js';
import { corsOptions } from './shared/common/security/cors.config.js';

async function bootstrap() {
  const app = await NestFactory.create<NestExpressApplication>(AppModule);

  app.useBodyParser('json', { limit: '64kb' });
  app.use(helmet());
  app.enableCors(corsOptions());
  // إغلاق لطيف: يوقف عمليات DSH الحيّة عند SIGTERM/SIGINT بدل تركها يتيمة.
  app.enableShutdownHooks();

  // TODO(logging backlog): ربط LoggerService كـ NestLogger عبر app.useLogger()
  // لتوحيد سجلات إقلاع Nest الداخلية مع Winston (مؤجل — ليست أولوية حاليًا).

  await app.listen(process.env.PORT ?? 3001);
  console.log('Active assistant: v3 (agent)');
}
void bootstrap();
