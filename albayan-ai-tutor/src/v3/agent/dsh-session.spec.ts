import {
  assistantTextOf,
  turnFailureOf,
  type DshSessionEvent,
} from './dsh-session.js';

describe('assistantTextOf', () => {
  it('joins the text blocks of an assistant message', () => {
    const event: DshSessionEvent = {
      type: 'assistant/message',
      data: {
        message: {
          role: 'assistant',
          content: [
            { type: 'text', text: 'أهلاً ' },
            { type: 'text', text: 'بك.' },
            { type: 'tool-call' },
          ],
        },
      },
    };

    expect(assistantTextOf(event)).toBe('أهلاً بك.');
  });

  it('ignores reasoning-only and non-assistant events', () => {
    expect(
      assistantTextOf({ type: 'tool/call', data: { turn: 1, step: 1 } }),
    ).toBe('');
    expect(
      assistantTextOf({
        type: 'assistant/message',
        data: {
          message: { role: 'assistant', content: [{ type: 'reasoning' }] },
        },
      }),
    ).toBe('');
  });
});

describe('turnFailureOf', () => {
  const turnEnd = (reason: unknown): DshSessionEvent =>
    ({ type: 'turn/end', data: { turn: 1, reason } }) as DshSessionEvent;

  it('is empty for a completed turn', () => {
    expect(turnFailureOf([turnEnd({ kind: 'completed' })])).toBeUndefined();
  });

  it('returns the upstream failure message', () => {
    const failure = turnFailureOf([
      turnEnd({ kind: 'error', error: { message: 'INVALID_ARGUMENT' } }),
    ]);
    expect(failure?.message).toBe('INVALID_ARGUMENT');
  });

  it('names a turn that ended without an error object', () => {
    const failure = turnFailureOf([turnEnd({ kind: 'aborted' })]);
    expect(failure?.message).toContain('aborted');
  });

  it('ignores turns with no reason at all', () => {
    expect(
      turnFailureOf([{ type: 'turn/end', data: { turn: 1 } }]),
    ).toBeUndefined();
    expect(turnFailureOf([])).toBeUndefined();
  });
});
