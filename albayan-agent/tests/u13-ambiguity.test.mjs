import test from 'node:test'
import assert from 'node:assert/strict'
import { argsHash } from '../core/canonical.mjs'
import { Ledger } from '../core/ledger.mjs'
import { createOpKeyBridge } from '../core/op-key.mjs'
import { selectOpenIntent } from '../core/resolve.mjs'
import { writeArtifact } from './helpers/artifact.mjs'

test('U-13 — ambiguous open intents escalate without issuing a key', () => {
  const H = argsHash({ lessonId: 'L-1' })
  const ledger = new Ledger({
    rows: [
      {
        sessionKey: 'S-1', tool: 'get_lesson_content', opKey: 'K-1', argsHash: H,
        status: 'PENDING', attempts: [{ callId: 'A', argsHash: H, at: 't0' }],
      },
      {
        sessionKey: 'S-1', tool: 'get_lesson_content', opKey: 'K-2', argsHash: H,
        status: 'PENDING', attempts: [{ callId: 'B', argsHash: H, at: 't1' }],
      },
    ],
  })

  let newKeys = 0
  const bridge = createOpKeyBridge({
    ledger,
    idFactory: () => { newKeys += 1; return 'K-NEW' },
  })

  const decision = bridge.issue({
    sessionKey: 'S-1', tool: 'get_lesson_content', callId: 'C', argsHash: H,
  })

  assert.equal(decision.decision, 'ESCALATED')
  assert.equal(decision.code, 'op_key_ambiguous')
  assert.equal(decision.status, 409)
  assert.equal(decision.opKey, undefined)
  assert.equal(decision.securityEvent.type, 'op_key_ambiguous')
  assert.equal(newKeys, 0)
  assert.equal(ledger.rows().length, 2)
  assert.equal(ledger.findByCallId('S-1', 'get_lesson_content', 'C'), undefined)

  const direct = selectOpenIntent(ledger.openIntents('S-1', 'get_lesson_content'))
  assert.equal(direct.decision, 'ESCALATED')
  assert.equal(direct.securityEvent.openIntents, 2)

  writeArtifact('U-13', 'ambiguity.json', {
    schema: 'U-13/ambiguity@1',
    decision: decision.decision,
    code: decision.code,
    status: decision.status,
    issuedKey: decision.opKey ?? null,
    securityEvent: decision.securityEvent,
    newKeysGenerated: newKeys,
    ledgerRowCount: ledger.rows().length,
    retryCallPersisted: ledger.findByCallId('S-1', 'get_lesson_content', 'C') !== undefined,
  })
})
