import { PassThrough, Readable, Writable } from 'node:stream';
import { JsonRpcError, JsonRpcLineTransport } from './json-rpc-lines.js';

function pair(): { input: PassThrough; output: Writable; sent: string[] } {
  const input = new PassThrough();
  const sent: string[] = [];
  const output = new Writable({
    write(chunk: Buffer, _encoding, callback) {
      sent.push(chunk.toString());
      callback();
    },
  });
  return { input, output, sent };
}

function frameOf(line: string): { id: string; method: string } {
  return JSON.parse(line) as { id: string; method: string };
}

describe('JsonRpcLineTransport', () => {
  it('correlates responses by id and delivers notifications', async () => {
    const { input, output, sent } = pair();
    const transport = new JsonRpcLineTransport(input, output);
    transport.start();
    const notifications: string[] = [];
    transport.onNotification((method) => notifications.push(method));

    const pending = transport.request<{ ok: boolean }>(
      'initialize',
      { a: 1 },
      1_000,
    );
    const request = frameOf(sent[0]);
    expect(request.method).toBe('initialize');

    input.write(
      `${JSON.stringify({ jsonrpc: '2.0', method: 'session.event', params: { x: 1 } })}\n`,
    );
    input.write('not-json\n');
    input.write(
      `${JSON.stringify({ jsonrpc: '2.0', id: request.id, result: { ok: true } })}\n`,
    );

    await expect(pending).resolves.toEqual({ ok: true });
    expect(notifications).toEqual(['session.event']);

    // Split frame across chunks: the transport must buffer until newline.
    const second = transport.request('session/wait', { sessionId: 's' }, 1_000);
    const id = frameOf(sent[1]).id;
    const line = `${JSON.stringify({ jsonrpc: '2.0', id, result: {} })}\n`;
    input.write(line.slice(0, 5));
    input.write(line.slice(5));
    await expect(second).resolves.toEqual({});
  });

  it('keeps multi-byte characters intact across chunk boundaries', async () => {
    const { input, output } = pair();
    const transport = new JsonRpcLineTransport(input, output);
    transport.start();
    const seen: unknown[] = [];
    transport.onNotification((_method, params) => seen.push(params));

    const payload = Buffer.from(
      `${JSON.stringify({
        jsonrpc: '2.0',
        method: 'session.event',
        params: { text: 'إجابة عربية كاملة' },
      })}\n`,
      'utf8',
    );
    const splitAt = payload.indexOf(Buffer.from('ع')) + 1; // inside the 2-byte letter
    input.write(payload.subarray(0, splitAt));
    input.write(payload.subarray(splitAt));

    await new Promise((resolve) => setImmediate(resolve));
    expect(seen).toEqual([{ text: 'إجابة عربية كاملة' }]);
  });

  it('rejects wire errors with code and data preserved', async () => {
    const { input, output, sent } = pair();
    const transport = new JsonRpcLineTransport(input, output);
    transport.start();

    const pending = transport.request(
      'session/resume',
      { sessionId: 'x' },
      1_000,
    );
    input.write(
      `${JSON.stringify({
        jsonrpc: '2.0',
        id: frameOf(sent[0]).id,
        error: {
          code: -32000,
          message: 'session "x" not found',
          data: { kind: 'missing' },
        },
      })}\n`,
    );

    const error = await pending.catch((value: unknown) => value);
    expect(error).toBeInstanceOf(JsonRpcError);
    expect((error as JsonRpcError).code).toBe(-32000);
    expect((error as JsonRpcError).message).toContain('not found');
    expect((error as JsonRpcError).data).toEqual({ kind: 'missing' });
  });

  it('times out, and close rejects pending plus later requests', async () => {
    const { input, output } = pair();
    const transport = new JsonRpcLineTransport(input, output);
    transport.start();

    await expect(transport.request('shutdown', undefined, 20)).rejects.toThrow(
      /timed out/,
    );

    const pending = transport.request('initialize', {}, 1_000);
    transport.close('peer died');
    await expect(pending).rejects.toThrow(/peer died/);
    await expect(transport.request('initialize', {}, 1_000)).rejects.toThrow(
      /peer died/,
    );
    // A closed transport must not throw when its input ends again.
    input.end();
  });

  it('drops frames when the peer stream ends', async () => {
    const { output } = pair();
    const input = new Readable({ read() {} });
    const transport = new JsonRpcLineTransport(input, output);
    transport.start();
    const pending = transport.request('initialize', {}, 1_000);
    input.push(null);
    await expect(pending).rejects.toThrow(/ended/);
  });

  it('answers a peer request with the handler result, and rejects unknown ones', async () => {
    const { input, output, sent } = pair();
    const transport = new JsonRpcLineTransport(input, output);
    transport.start();

    transport.onRequest((method, params) => {
      expect(method).toBe('user-question/ask');
      expect(params).toEqual({ requestId: 'r1' });
      return Promise.resolve({
        answers: [{ id: 'grade', selected: ['أول ثانوي'] }],
      });
    });

    input.write(
      `${JSON.stringify({ jsonrpc: '2.0', id: 'peer_1', method: 'user-question/ask', params: { requestId: 'r1' } })}\n`,
    );
    await new Promise((resolve) => setImmediate(resolve));

    expect(JSON.parse(sent[0])).toEqual({
      jsonrpc: '2.0',
      id: 'peer_1',
      result: { answers: [{ id: 'grade', selected: ['أول ثانوي'] }] },
    });

    transport.onRequest(() => Promise.reject(new Error('no such method')));
    input.write(
      `${JSON.stringify({ jsonrpc: '2.0', id: 'peer_2', method: 'other', params: {} })}\n`,
    );
    await new Promise((resolve) => setImmediate(resolve));

    expect(JSON.parse(sent[1])).toEqual({
      jsonrpc: '2.0',
      id: 'peer_2',
      error: { code: -32603, message: 'no such method' },
    });
  });

  it('rejects a peer request when no handler is registered', async () => {
    const { input, output, sent } = pair();
    const transport = new JsonRpcLineTransport(input, output);
    transport.start();

    input.write(
      `${JSON.stringify({ jsonrpc: '2.0', id: 7, method: 'user-question/ask', params: {} })}\n`,
    );
    await new Promise((resolve) => setImmediate(resolve));

    expect(JSON.parse(sent[0])).toEqual({
      jsonrpc: '2.0',
      id: 7,
      error: { code: -32601, message: 'Unsupported request user-question/ask' },
    });
  });
});
