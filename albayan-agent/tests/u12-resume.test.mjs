import test from 'node:test'
import assert from 'node:assert/strict'
import { argsHash } from '../core/canonical.mjs'
import { Ledger } from '../core/ledger.mjs'
import { createOpKeyBridge } from '../core/op-key.mjs'
import { parseToolCalls } from '../core/dsh-log.mjs'
import { writeArtifact } from './helpers/artifact.mjs'

test('U-12 — original op_key is recovered from the durable attempt after resume', () => {
  const H = argsHash({ lessonId: 'L-1' })
  const dshLog = [
    { type: 'tool/call', callId: 'A', tool: 'get_lesson_content', sessionId: 'S-1', args: { lessonId: 'L-1' } },
    { type: 'tool/result', callId: 'A', tool: 'get_lesson_content', sessionId: 'S-1' },
  ]

  const calls = parseToolCalls(dshLog)
  assert.equal(calls.length, 1)
  assert.equal(calls[0].callId, 'A')
  assert.equal(calls[0].sessionKey, 'S-1')

  const ledger = new Ledger({
    rows: [{
      sessionKey: 'S-1',
      tool: 'get_lesson_content',
      opKey: 'K-ORIGINAL',
      argsHash: H,
      status: 'OUTCOME_UNKNOWN',
      attempts: [{ callId: 'A', argsHash: H, at: '2026-12-03T00:00:00.000Z' }],
    }],
  })

  let newKeys = 0
  const bridge = createOpKeyBridge({
    ledger,
    idFactory: () => { newKeys += 1; return `K-NEW-${newKeys}` },
  })

  const fromOriginal = bridge.issue({
    sessionKey: 'S-1',
    tool: 'get_lesson_content',
    callId: calls[0].callId,
    argsHash: H,
  })
  const fromRetry = bridge.issue({
    sessionKey: 'S-1',
    tool: 'get_lesson_content',
    callId: 'B',
    argsHash: H,
  })

  assert.equal(fromOriginal.opKey, 'K-ORIGINAL')
  assert.equal(fromRetry.opKey, 'K-ORIGINAL')
  assert.equal(newKeys, 0)
  assert.equal(ledger.rows().length, 1)

  const attemptTable = ledger.rows()[0].attempts.map(attempt => ({
    callId: attempt.callId,
    opKey: ledger.rows()[0].opKey,
  }))
  assert.deepEqual(attemptTable.map(row => row.callId), ['A', 'B'])

  writeArtifact('U-12', 'resume.json', {
    schema: 'U-12/resume@1',
    dshParsedCalls: calls,
    originalOpKey: 'K-ORIGINAL',
    recoveredFromA: fromOriginal.opKey,
    recoveredFromB: fromRetry.opKey,
    newKeysGenerated: newKeys,
    ledgerRowCount: ledger.rows().length,
    attempts: attemptTable,
  })
})
