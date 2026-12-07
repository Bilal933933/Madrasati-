import { ConfigService } from '@nestjs/config';
import { Test } from '@nestjs/testing';
import { EventEmitter } from 'node:events';
import { createHmac } from 'node:crypto';
import { request as httpRequest, type RequestOptions } from 'node:http';
import { LoggerService } from '../../shared/common/logger/logger.service.js';
import { AgentBridgeClient } from './agent-bridge.client.js';
import { sessionIdForThread } from './session-id.js';

jest.mock('node:http', () => ({
  ...jest.requireActual<Record<string, unknown>>('node:http'),
  request: jest.fn(),
}));

const requestMock = jest.mocked(httpRequest);

const logger = {
  debug: jest.fn(),
  info: jest.fn(),
  warn: jest.fn(),
  error: jest.fn(),
} as unknown as LoggerService;

function verify(
  options: RequestOptions,
  body: string,
  secret: string,
): boolean {
  const headers = (options.headers ?? {}) as Record<string, string>;
  const bodyHash = createHmac('sha256', 'body').update(body).digest('hex');
  const material = [
    'POST',
    (options.path ?? '').split('?')[0],
    String(headers['x-albayan-timestamp']),
    String(headers['x-albayan-nonce']),
    bodyHash,
  ].join('\n');
  const expected = createHmac('sha256', secret).update(material).digest('hex');
  return expected === headers['x-albayan-signature'];
}

function respond(statusCode: number, json: unknown): void {
  const impl = (
    _options: RequestOptions,
    callback?: (res: EventEmitter & { statusCode: number }) => void,
  ): EventEmitter => {
    const req = new EventEmitter() as EventEmitter & {
      end: jest.Mock;
      destroy: jest.Mock;
    };
    req.destroy = jest.fn();
    req.end = jest.fn(() => {
      const res = new EventEmitter() as EventEmitter & {
        statusCode: number;
      };
      res.statusCode = statusCode;
      callback?.(res);
      setImmediate(() => {
        res.emit('data', Buffer.from(JSON.stringify(json)));
        res.emit('end');
      });
    });
    return req;
  };
  requestMock.mockImplementation(impl as unknown as typeof httpRequest);
}

function client(config: Record<string, string>): AgentBridgeClient {
  return new AgentBridgeClient(new ConfigService(config), logger);
}

describe('AgentBridgeClient', () => {
  beforeEach(() => {
    requestMock.mockReset();
  });

  it('receives ConfigService through Nest DI (not left undefined)', async () => {
    const moduleRef = await Test.createTestingModule({
      providers: [
        AgentBridgeClient,
        { provide: ConfigService, useValue: new ConfigService({}) },
        { provide: LoggerService, useValue: logger },
      ],
    }).compile();

    const bridge = moduleRef.get(AgentBridgeClient);
    await expect(
      bridge.deleteSession({ sessionId: 'thread-1', studentId: 7 }),
    ).resolves.toMatchObject({ status: 'SKIPPED' });
    await moduleRef.close();
  });

  it('derives the session id on the server and refuses non-numeric ids', () => {
    expect(sessionIdForThread(42)).toBe('thread-42');
    expect(sessionIdForThread(42n)).toBe('thread-42');
    expect(() => sessionIdForThread(0)).toThrow();
    expect(() => sessionIdForThread('1;rm -rf /')).toThrow();
  });

  it('skips the bridge when the runtime is disabled', async () => {
    const receipt = await client({}).deleteSession({
      sessionId: 'thread-1',
      studentId: 7,
    });
    expect(receipt.status).toBe('SKIPPED');
    expect(requestMock).not.toHaveBeenCalled();
  });

  it('signs the request and accepts DELETED', async () => {
    respond(200, {
      status: 'DELETED',
      sessionId: 'thread-7',
      requestId: 'r',
      sessions: 2,
      residual: { count: 0, paths: [] },
    });

    const receipt = await client({
      AGENT_RUNTIME_ENABLED: 'true',
      AGENT_BRIDGE_SOCKET: '/tmp/bridge.sock',
      AGENT_BRIDGE_SECRET: 'test-secret',
    }).deleteSession({ sessionId: 'thread-7', studentId: 7, requestId: 'r' });

    expect(receipt.status).toBe('DELETED');
    type HttpCall = [RequestOptions, (res: unknown) => void];
    const [options, callback] = (
      requestMock.mock.calls as unknown as HttpCall[]
    )[0];
    expect(options.path).toBe('/v1/sessions/thread-7/delete');
    expect(options.socketPath).toBe('/tmp/bridge.sock');
    expect(typeof callback).toBe('function');
    const req = requestMock.mock.results[0].value as unknown as EventEmitter & {
      end: jest.Mock;
    };
    const endMock = req.end as unknown as { mock: { calls: Array<[string]> } };
    const [body] = endMock.mock.calls[0];
    expect(verify(options, body, 'test-secret')).toBe(true);
    expect(JSON.parse(body)).toEqual({ studentId: 7, requestId: 'r' });
    const headers = options.headers as Record<string, string>;
    expect(headers['x-albayan-nonce']).toMatch(/^[0-9a-f-]{36}$/);
  });

  it('treats NOT_FOUND as an idempotent success', async () => {
    respond(200, { status: 'NOT_FOUND' });
    const receipt = await client({
      AGENT_RUNTIME_ENABLED: 'true',
      AGENT_BRIDGE_SOCKET: '/tmp/bridge.sock',
      AGENT_BRIDGE_SECRET: 'test-secret',
    }).deleteSession({ sessionId: 'thread-8', studentId: 7 });

    expect(receipt.status).toBe('NOT_FOUND');
  });

  it('fails closed on PARTIAL and on a busy session', async () => {
    respond(200, {
      status: 'PARTIAL',
      residual: { count: 1, paths: ['/x'] },
    });
    const api = client({
      AGENT_RUNTIME_ENABLED: 'true',
      AGENT_BRIDGE_SOCKET: '/tmp/bridge.sock',
      AGENT_BRIDGE_SECRET: 'test-secret',
    });
    await expect(
      api.deleteSession({ sessionId: 'thread-9', studentId: 7 }),
    ).rejects.toMatchObject({ status: 500, code: 'INTERNAL' });

    respond(409, { error: 'SESSION_BUSY' });
    await expect(
      api.deleteSession({ sessionId: 'thread-9', studentId: 7 }),
    ).rejects.toMatchObject({ status: 409 });
  });
});
