import { randomUUID } from 'node:crypto';
import { Readable, Writable } from 'node:stream';
import { StringDecoder } from 'node:string_decoder';

/**
 * ناقل JSON-RPC 2.0 بسطور مفصولة، بحجم أدنى وبلا اعتماديات.
 *
 * DSH يرسم إطارًا واحدًا لكل سطر على stdio. لا نستخدم مكتبة SDK هنا كي لا
 * نضيف حزمة إلى المنتج، لكن السلوك مطابق للعقد: طلب بمعرّف، واستجابة بمعرّف
 * وحده، وإشعار بـ`method` وحده.
 */

const MAX_LINE_BYTES = 8 * 1024 * 1024;
const DEFAULT_TIMEOUT_MS = 20_000;

export class JsonRpcError extends Error {
  readonly code: number | undefined;
  readonly data: unknown;

  constructor(message: string, code?: number, data?: unknown) {
    super(message);
    this.name = 'JsonRpcError';
    this.code = code;
    this.data = data;
  }
}

interface Pending {
  resolve: (value: unknown) => void;
  reject: (error: Error) => void;
  timer: NodeJS.Timeout;
}

interface Frame {
  jsonrpc?: string;
  id?: string | number;
  method?: string;
  params?: unknown;
  result?: unknown;
  error?: { code?: number; message?: string; data?: unknown };
}

/** معالج طلب قادم من DSH (عكس اتجاه `request`): يُعيد النتيجة أو يرمي. */
export type JsonRpcRequestHandler = (
  method: string,
  params: unknown,
) => Promise<unknown>;

export class JsonRpcLineTransport {
  private readonly pending = new Map<string, Pending>();
  private buffer = '';
  private readonly decoder = new StringDecoder('utf8');
  private failure: Error | undefined;
  private started = false;
  private notificationHandler:
    ((method: string, params: unknown) => void) | undefined;
  private requestHandler: JsonRpcRequestHandler | undefined;

  constructor(
    private readonly input: Readable,
    private readonly output: Writable,
  ) {}

  start(): void {
    if (this.started) return;
    this.started = true;
    this.input.on('data', this.onData);
    this.input.on('error', this.onInputError);
    this.input.on('end', this.onInputEnd);
    this.input.on('close', this.onInputClose);
  }

  onNotification(handler: (method: string, params: unknown) => void): void {
    this.notificationHandler = handler;
  }

  /** طلبات DSH إلينا (`user-question/ask`). معالج واحد كافٍ لعملية واحدة. */
  onRequest(handler: JsonRpcRequestHandler): void {
    this.requestHandler = handler;
  }

  request<T>(
    method: string,
    params: unknown,
    timeoutMs = DEFAULT_TIMEOUT_MS,
  ): Promise<T> {
    if (this.failure !== undefined) return Promise.reject(this.failure);

    const id = `req_${randomUUID().replace(/-/g, '')}`;
    return new Promise<T>((resolve, reject) => {
      const timer = setTimeout(() => {
        this.pending.delete(id);
        reject(new JsonRpcError(`${method} timed out after ${timeoutMs}ms`));
      }, timeoutMs);
      timer.unref();

      this.pending.set(id, {
        resolve: (value) => resolve(value as T),
        reject,
        timer,
      });

      try {
        this.write({ jsonrpc: '2.0', id, method, params });
      } catch (error) {
        this.settleFailure(id, error);
      }
    });
  }

  /** يرفض كل الطلبات المعلّقة ويمنع أي طلب لاحق. */
  close(reason = 'JSON-RPC transport closed'): void {
    if (this.failure === undefined) this.failure = new Error(reason);
    this.buffer += this.decoder.end();
    this.input.off('data', this.onData);
    this.input.off('error', this.onInputError);
    this.input.off('end', this.onInputEnd);
    this.input.off('close', this.onInputClose);
    for (const [id] of this.pending) this.settleFailure(id, this.failure);
  }

  private readonly onData = (chunk: Buffer | string): void => {
    this.buffer += this.decoder.write(chunk);
    if (Buffer.byteLength(this.buffer, 'utf8') > MAX_LINE_BYTES) {
      this.close('JSON-RPC frame exceeds 8 MiB');
      return;
    }

    let index = this.buffer.indexOf('\n');
    while (index !== -1) {
      const line = this.buffer.slice(0, index).trim();
      this.buffer = this.buffer.slice(index + 1);
      if (line !== '') this.onLine(line);
      index = this.buffer.indexOf('\n');
    }
  };

  private readonly onInputError = (error: Error): void => {
    this.close(`JSON-RPC input failed: ${error.message}`);
  };

  private readonly onInputEnd = (): void => {
    this.close('JSON-RPC input ended');
  };

  private readonly onInputClose = (): void => {
    this.close('JSON-RPC input closed');
  };

  private onLine(line: string): void {
    let frame: Frame;
    try {
      frame = JSON.parse(line) as Frame;
    } catch {
      return; // سطر تالف يُهمَل، مثل SDK
    }
    if (frame === null || typeof frame !== 'object') return;

    if (typeof frame.method === 'string' && frame.id === undefined) {
      this.notificationHandler?.(frame.method, frame.params);
      return;
    }
    if (typeof frame.method === 'string' && frame.id !== undefined) {
      this.answerRequest(frame.id, frame.method, frame.params);
      return;
    }
    if (typeof frame.id !== 'string') return;

    const entry = this.pending.get(frame.id);
    if (entry === undefined) return;
    clearTimeout(entry.timer);
    this.pending.delete(frame.id);

    if (frame.error !== undefined) {
      entry.reject(
        new JsonRpcError(
          frame.error.message ?? 'JSON-RPC request failed',
          frame.error.code,
          frame.error.data,
        ),
      );
      return;
    }
    entry.resolve(frame.result);
  }

  private write(frame: Record<string, unknown>): void {
    this.output.write(`${JSON.stringify(frame)}\n`);
  }

  /** يردّ على طلب قادم: نتيجة أو خطأ JSON-RPC، بلا تعليق الطلب أبدًا. */
  private answerRequest(
    id: string | number,
    method: string,
    params: unknown,
  ): void {
    const reply = (payload: Record<string, unknown>): void => {
      try {
        this.write({ jsonrpc: '2.0', id, ...payload });
      } catch {
        // الأنبوب مغلق: لا شيء يُنتظر بعدها.
      }
    };

    const handler = this.requestHandler;
    if (handler === undefined) {
      reply({
        error: { code: -32601, message: `Unsupported request ${method}` },
      });
      return;
    }

    handler(method, params).then(
      (result) => reply({ result: result ?? {} }),
      (error: unknown) =>
        reply({
          error: {
            code: -32603,
            message: error instanceof Error ? error.message : String(error),
          },
        }),
    );
  }

  private settleFailure(id: string, error: unknown): void {
    const entry = this.pending.get(id);
    if (entry === undefined) return;
    clearTimeout(entry.timer);
    this.pending.delete(id);
    entry.reject(error instanceof Error ? error : new Error(String(error)));
  }
}
