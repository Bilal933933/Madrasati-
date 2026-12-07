import { Injectable } from '@nestjs/common';
import { ConfigService } from '@nestjs/config';
import { createHmac, randomUUID } from 'node:crypto';
import { request as httpRequest, type RequestOptions } from 'node:http';
import { AppError } from '../../shared/common/errors/app-error.js';
import { ErrorCode } from '../../shared/common/errors/error-codes.js';
import { LoggerService } from '../../shared/common/logger/logger.service.js';

/**
 * عميل الجسر: NestJS يقرّر الحذف، والجسر ينفّذه على القرص.
 *
 * العقد:
 * - `sessionId` يُشتق من `threadId` على الخادم، ولا يُقبل من العميل.
 * - الطلب موقّع HMAC-SHA256 على (method، path، timestamp، nonce، hash الجسم).
 * - `NOT_FOUND` نجاح (idempotent)، و`PARTIAL` فشل صريح.
 * - عند تعطيل التشغيل (`AGENT_RUNTIME_ENABLED != true`) لا يوجد أثر على القرص،
 *   فيُعاد `SKIPPED` ويُكمل حذف الصف كما كان السلوك السابق.
 */

export type SessionDeletionStatus = 'DELETED' | 'NOT_FOUND' | 'SKIPPED';

export interface SessionDeletionReceipt {
  status: SessionDeletionStatus;
  sessionId: string;
  requestId: string;
  sessions?: number;
  residual?: { count: number; paths: string[] };
  removed?: Array<{ kind: string; path: string }>;
}

const MAX_RESPONSE = 1024 * 1024;
const REQUEST_TIMEOUT_MS = 15_000;

function sign(
  secret: string,
  parts: {
    method: string;
    path: string;
    timestamp: number;
    nonce: string;
    body: string;
  },
): string {
  const bodyHash = createHmac('sha256', 'body')
    .update(parts.body)
    .digest('hex');
  const material = [
    parts.method.toUpperCase(),
    parts.path,
    String(parts.timestamp),
    parts.nonce,
    bodyHash,
  ].join('\n');
  return createHmac('sha256', secret).update(material).digest('hex');
}

@Injectable()
export class AgentBridgeClient {
  constructor(
    private readonly config: ConfigService,
    private readonly logger: LoggerService,
  ) {}

  async deleteSession(input: {
    sessionId: string;
    studentId: number;
    requestId?: string;
  }): Promise<SessionDeletionReceipt> {
    const requestId = input.requestId ?? randomUUID();
    if (this.config.get<string>('AGENT_RUNTIME_ENABLED') !== 'true') {
      return { status: 'SKIPPED', sessionId: input.sessionId, requestId };
    }

    const secret = this.config.get<string>('AGENT_BRIDGE_SECRET');
    if (secret === undefined || secret === '') {
      throw new AppError({
        code: ErrorCode.INTERNAL,
        status: 503,
        userMessage: 'خدمة إدارة المحادثات غير مهيّأة.',
        details: { missing: 'AGENT_BRIDGE_SECRET' },
      });
    }

    const path = `/v1/sessions/${encodeURIComponent(input.sessionId)}/delete`;
    const body = JSON.stringify({ studentId: input.studentId, requestId });
    const timestamp = Date.now();
    const nonce = randomUUID();
    const signature = sign(secret, {
      method: 'POST',
      path,
      timestamp,
      nonce,
      body,
    });

    const response = await this.send(path, body, {
      'x-albayan-timestamp': String(timestamp),
      'x-albayan-nonce': nonce,
      'x-albayan-signature': signature,
    });

    if (response.statusCode === 409) {
      throw new AppError({
        code: ErrorCode.INTERNAL,
        status: 409,
        userMessage: 'المحادثة قيد الاستخدام الآن. أنهِ الرد ثم أعد المحاولة.',
        details: { bridge: response.json },
      });
    }
    if (response.statusCode !== 200) {
      this.logger.error(
        { event: 'agent_bridge_deletion_failed' },
        'Bridge deletion failed',
        undefined,
        { statusCode: response.statusCode, bridge: response.json },
      );
      throw new AppError({
        code: ErrorCode.INTERNAL,
        status: 502,
        userMessage: 'تعذّر حذف المحادثة. حاول مرة أخرى.',
        details: { bridge: response.json },
      });
    }

    const receipt = response.json as
      | {
          status?: string;
          sessions?: number;
          residual?: { count: number; paths: string[] };
          removed?: Array<{ kind: string; path: string }>;
        }
      | undefined;
    if (receipt?.status === 'PARTIAL') {
      throw new AppError({
        code: ErrorCode.INTERNAL,
        status: 500,
        userMessage: 'لم يكتمل حذف بيانات المحادثة. حاول مرة أخرى.',
        details: { bridge: response.json },
      });
    }
    if (receipt?.status !== 'DELETED' && receipt?.status !== 'NOT_FOUND') {
      throw new AppError({
        code: ErrorCode.INTERNAL,
        status: 502,
        userMessage: 'تعذّر حذف المحادثة. حاول مرة أخرى.',
        details: { bridge: response.json },
      });
    }

    return {
      status: receipt.status,
      sessionId: input.sessionId,
      requestId,
      sessions: receipt.sessions,
      residual: receipt.residual,
      removed: receipt.removed,
    };
  }

  private send(
    path: string,
    body: string,
    headers: Record<string, string>,
  ): Promise<{ statusCode: number; json: unknown }> {
    const socketPath = this.config.get<string>('AGENT_BRIDGE_SOCKET');
    const url = this.config.get<string>('AGENT_BRIDGE_URL');

    return new Promise((resolve, reject) => {
      const options: RequestOptions = {
        method: 'POST',
        path,
        headers: {
          ...headers,
          'content-type': 'application/json',
          'content-length': Buffer.byteLength(body),
        },
        timeout: REQUEST_TIMEOUT_MS,
      };
      if (socketPath !== undefined && socketPath !== '')
        options.socketPath = socketPath;
      else if (url !== undefined && url !== '') {
        const parsed = new URL(url);
        options.hostname = parsed.hostname;
        options.port = parsed.port === '' ? 80 : Number(parsed.port);
      } else {
        reject(
          new AppError({
            code: ErrorCode.INTERNAL,
            status: 503,
            userMessage: 'خدمة إدارة المحادثات غير مهيّأة.',
            details: { missing: 'AGENT_BRIDGE_SOCKET' },
          }),
        );
        return;
      }

      const req = httpRequest(options, (res) => {
        const chunks: Buffer[] = [];
        let size = 0;
        res.on('data', (chunk: Buffer) => {
          size += chunk.length;
          if (size > MAX_RESPONSE) {
            req.destroy(new Error('bridge response exceeds 1 MiB'));
            return;
          }
          chunks.push(chunk);
        });
        res.on('end', () => {
          const text = Buffer.concat(chunks).toString('utf8');
          let json: unknown = undefined;
          try {
            json = text === '' ? undefined : JSON.parse(text);
          } catch {
            json = { raw: text };
          }
          resolve({ statusCode: res.statusCode ?? 0, json });
        });
      });

      req.on('timeout', () =>
        req.destroy(new Error('bridge request timed out')),
      );
      req.on('error', (error) => {
        reject(
          new AppError({
            code: ErrorCode.INTERNAL,
            status: 502,
            userMessage: 'تعذّر الوصول إلى خدمة إدارة المحادثات.',
            details: { message: error.message },
          }),
        );
      });
      req.end(body);
    });
  }
}
