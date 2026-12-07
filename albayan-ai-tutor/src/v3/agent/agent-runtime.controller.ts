import {
  Body,
  Controller,
  Get,
  HttpCode,
  Param,
  ParseIntPipe,
  Post,
  Req,
  UseGuards,
  UsePipes,
} from '@nestjs/common';
import { Request } from 'express';
import { AiRestGuard } from '../../shared/auth/ai-rest.guard.js';
import { CustomValidationPipe } from '../../shared/common/pipes/validation.pipe.js';
import { AgentChatService, type AgentAnswer } from './agent-chat.service.js';
import {
  AgentRuntimeService,
  type AgentRuntimeMetrics,
} from './agent-runtime.service.js';
import { AgentPromptDto } from './dto/prompt.dto.js';

interface AuthedRequest extends Request {
  user: { userId: number; role: string };
}

/**
 * مسار REST لسؤال واحد على محادثة يملكها الطالب.
 * يستخدم نفس حالة الاستخدام (`AgentChatService`) كبوابة WebSocket:
 * ملكية ← حفظ السؤال ← الدور ← حفظ الرد، فيتطابق السلوك بين النقلين.
 * ويعرض لقطة مقاييس مجمّعة للمراقبة (بلا بيانات شخصية).
 */
@Controller('api/agent')
@UseGuards(AiRestGuard)
@UsePipes(CustomValidationPipe)
export class AgentRuntimeController {
  constructor(
    private readonly chat: AgentChatService,
    private readonly runtime: AgentRuntimeService,
  ) {}

  @Post('threads/:threadId/prompt')
  @HttpCode(200)
  prompt(
    @Req() req: AuthedRequest,
    @Param('threadId', ParseIntPipe) threadId: number,
    @Body() dto: AgentPromptDto,
  ): Promise<AgentAnswer> {
    return this.chat.ask({
      userId: req.user.userId,
      threadId,
      question: dto.text,
    });
  }

  @Get('metrics')
  metrics(): AgentRuntimeMetrics {
    return this.runtime.metrics();
  }
}
