import 'dotenv/config';
import { MiddlewareConsumer, Module, NestModule } from '@nestjs/common';
import { ConfigModule } from '@nestjs/config';
import { APP_FILTER, APP_GUARD } from '@nestjs/core';
import { ThrottlerGuard, ThrottlerModule } from '@nestjs/throttler';
import { AuthModule } from './shared/auth/auth.module.js';
import { GlobalExceptionFilter } from './shared/common/errors/global-exception.filter.js';
import { AppLoggerMiddleware } from './shared/common/logger/app-logger.middleware.js';
import { LoggerModule } from './shared/common/logger/logger.module.js';
import { PrismaModule } from './shared/prisma/prisma.module.js';
import { V3Module } from './v3/v3.module.js';

/**
 * جذر التركيب: البنية التحتية (السجلات، الإعدادات، الحدود، القاعدة، المصادقة)
 * هنا مرة واحدة، وكل حزمة إصدار تضيف نطاقها فقط.
 *
 * الحزمة الفعّالة الآن `V3Module` وحدها. لا يوجد تراجع تلقائي بلا إعادة نشر:
 * للعودة إلى إصدار سابق يُستبدل السطر أدناه ويُبنى من جديد.
 * (v1 وv2 خارج البناء في `tsconfig.build.json`، لكن كودهما محفوظ في المستودع.)
 */
@Module({
  imports: [
    LoggerModule,
    ConfigModule.forRoot({ isGlobal: true }),
    ThrottlerModule.forRoot({
      throttlers: [{ name: 'default', ttl: 60_000, limit: 100 }],
      // حارس HTTP فقط؛ حد قناة WebSocket مسؤولية الحزمة نفسها.
      skipIf: (context) => context.getType() === 'ws',
    }),
    PrismaModule,
    AuthModule,
    V3Module,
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
export class AppModule implements NestModule {
  configure(consumer: MiddlewareConsumer): void {
    consumer.apply(AppLoggerMiddleware).forRoutes('*');
  }
}
