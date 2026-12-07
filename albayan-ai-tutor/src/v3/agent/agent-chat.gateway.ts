import { UseGuards } from '@nestjs/common';
import {
  ConnectedSocket,
  MessageBody,
  OnGatewayDisconnect,
  SubscribeMessage,
  WebSocketGateway,
} from '@nestjs/websockets';
import { Socket } from 'socket.io';
import { AiSessionGuard } from '../../shared/auth/ai-session.guard.js';
import { corsOrigins } from '../../shared/common/security/cors.config.js';
import { CustomValidationPipe } from '../../shared/common/pipes/validation.pipe.js';
import {
  codeOf,
  messageOf,
  statusOf,
} from '../../shared/common/errors/global-exception.filter.js';
import { LoggerService } from '../../shared/common/logger/logger.service.js';
import { AgentChatService } from './agent-chat.service.js';
import {
  assistantTextOf,
  type DshSessionEvent,
  type DshUserQuestionRequest,
  type DshUserQuestionResult,
} from './dsh-session.js';
import { UserQuestionBroker } from './user-question-broker.js';
import { AgentQuestionDto } from './dto/agent-question.dto.js';
import { UserAnswerDto } from './dto/user-answer.dto.js';

/**
 * بث وكيل DSH إلى الواجهة على قناة مستقلة (`agent`)، بنفس عقد أحداث v2:
 * `status` / `response-chunk` / `response-complete` / `error` — فالفرونت يعمل بلا تعديل.
 *
 * حدوده المقصودة:
 * - DSH لا يبثّ دلتات حيّة عبر SDK؛ الشريحة تُرسل عند اكتمال كل خطوة مساعد.
 * - الحفظ هو ما رآه الطالب فعلاً (نص الشرائح)، لا نص الخطوة الأخيرة فقط.
 * - انقطاع العميل لا يقطع الدور: يكتمل ويُحفظ، والتاريخ يعرضه عند إعادة التحميل.
 */
@WebSocketGateway({
  namespace: 'agent',
  cors: {
    origin: corsOrigins(),
  },
})
@UseGuards(AiSessionGuard)
export class AgentChatGateway implements OnGatewayDisconnect {
  constructor(
    private readonly chat: AgentChatService,
    private readonly broker: UserQuestionBroker,
    private readonly loggerService: LoggerService,
  ) {}

  @SubscribeMessage('question')
  async handleQuestion(
    @MessageBody(CustomValidationPipe) payload: AgentQuestionDto,
    @ConnectedSocket() client: Socket,
  ): Promise<void> {
    const userId = (client.data as { userId: number }).userId;
    const { threadId, question } = payload;
    const start = Date.now();

    this.loggerService.debug(
      { event: 'agent_question_received', userId, threadId },
      'Agent received a question',
      { questionLength: question.length },
    );

    const asked: string[] = [];

    try {
      const onStatus = (status: 'searching_knowledge' | 'generating'): void => {
        client.emit('status', {
          status,
          message:
            status === 'searching_knowledge'
              ? 'جاري البحث في محتوى المادة...'
              : 'جاري إنشاء الإجابة...',
        });
      };

      const result = await this.chat.ask({
        userId,
        threadId,
        question,
        onStatus,
        onEvent: (event) => this.forward(event, client),
        onUserQuestion: (request) =>
          this.askStudent(client, userId, threadId, request, asked),
      });

      this.loggerService.info(
        { event: 'agent_question_answered', userId, threadId },
        'Agent answered',
        {
          durationMs: Date.now() - start,
          answerLength: result.reply.length,
          resumed: result.resumed,
        },
      );

      client.emit('response-complete', { success: true });
    } catch (error) {
      this.loggerService.error(
        { event: 'agent_question_failed', userId, threadId },
        'Agent failed to answer',
        error,
      );
      client.emit('error', {
        code: codeOf(error),
        message: messageOf(error),
        statusCode: statusOf(error),
        timestamp: new Date().toISOString(),
      });
      // لا يُعاد الرمي: الخطأ أُرسل بشكل v2 نفسه، ورميه يضيف حدث `exception` مضلِّلًا.
    } finally {
      // أي سؤال بقي معلّقًا بعد انتهاء الدور يُلغى صراحةً بدل تعليق النموذج.
      for (const requestId of asked) this.broker.cancel(requestId);
    }
  }

  /** جواب الطالب على أسئلة النموذج من الواجهة. */
  @SubscribeMessage('user-answer')
  handleAnswer(
    @MessageBody(CustomValidationPipe) payload: UserAnswerDto,
    @ConnectedSocket() client: Socket,
  ): void {
    const userId = (client.data as { userId: number }).userId;
    const accepted = this.broker.answer({
      connectionId: client.id,
      userId,
      threadId: payload.threadId,
      requestId: payload.requestId,
      answers: payload.answers,
    });

    // طلب قديم أو من جلسة أخرى: يُهمَل بهدوء، لا خطأ يعطّل الواجهة.
    if (!accepted) return;

    client.emit('status', {
      status: 'generating',
      message: 'جاري إنشاء الإجابة...',
    });
  }

  /** إغلاق التبويب أثناء سؤال معلّق: يُلغى السؤال ولا يبقى النموذج منتظرًا. */
  handleDisconnect(client: Socket): void {
    this.broker.cancelConnection(client.id);
  }

  /** يبثّ سؤال النموذج للطالب وينتظر جوابه، أو يلغي بعد المهلة. */
  private askStudent(
    client: Socket,
    userId: number,
    threadId: number,
    request: DshUserQuestionRequest,
    asked: string[],
  ): Promise<DshUserQuestionResult> {
    asked.push(request.requestId);

    client.emit('user-question', {
      requestId: request.requestId,
      questions: request.questions.map((question) => ({
        id: question.id,
        question: question.question,
        ...(question.detail === undefined ? {} : { detail: question.detail }),
        ...(question.header === undefined ? {} : { header: question.header }),
        ...(question.options === undefined
          ? {}
          : { options: question.options }),
        ...(question.multiSelect === undefined
          ? {}
          : { multiSelect: question.multiSelect }),
      })),
    });

    return this.broker.ask({
      connectionId: client.id,
      userId,
      threadId,
      request,
      onTimeout: (requestId) =>
        client.emit('user-question-cancelled', { requestId }),
    });
  }

  /** يبثّ الحدث كحالة أو شريحة؛ الحفظ يجري في `AgentChatService`. */
  private forward(event: DshSessionEvent, client: Socket): void {
    switch (event.type) {
      case 'turn/start':
        client.emit('status', {
          status: 'generating',
          message: 'جاري إنشاء الإجابة...',
        });
        return;
      case 'tool/call':
        client.emit('status', {
          status: 'working',
          message: 'جاري تنفيذ خطوة إضافية...',
        });
        return;
      case 'assistant/message': {
        const chunk = assistantTextOf(event);
        if (chunk === '') return;
        client.emit('response-chunk', { chunk });
        return;
      }
      default:
        return;
    }
  }
}
