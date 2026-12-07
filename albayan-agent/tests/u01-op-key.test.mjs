import test from 'node:test'
import assert from 'node:assert/strict'
import { argsHash, canonicalJson } from '../core/canonical.mjs'
import { Ledger } from '../core/ledger.mjs'
import { createOpKeyBridge } from '../core/op-key.mjs'
import { writeArtifact } from './helpers/artifact.mjs'

test('U-01 — op_key stability across retries and restarts; args_hash sensitivity', () => {
  const base = { lessonId: 'L-1', mode: 'summary' }
  const H = argsHash(base)
  let counter = 0
  const idFactory = () => `00000000-0000-4000-8000-${String(++counter).padStart(12, '0')}`

  const ledger = new Ledger()
  const bridge = createOpKeyBridge({ ledger, idFactory })

  const first = bridge.issue({ sessionKey: 'S-1', tool: 'get_lesson_content', callId: 'A', argsHash: H })
  const second = bridge.issue({ sessionKey: 'S-1', tool: 'get_lesson_content', callId: 'A', argsHash: H })
  assert.equal(first.decision, 'ISSUED')
  assert.equal(second.decision, 'REUSED')
  assert.equal(first.opKey, second.opKey)

  const restarts = []
  for (let i = 0; i < 3; i += 1) {
    const rebuilt = new Ledger({ rows: ledger.snapshot() })
    const rebuiltBridge = createOpKeyBridge({ ledger: rebuilt, idFactory: () => 'unexpected-new-key' })
    const result = rebuiltBridge.issue({
      sessionKey: 'S-1',
      tool: 'get_lesson_content',
      callId: 'A',
      argsHash: H,
    })
    restarts.push(result.opKey)
    assert.equal(result.opKey, first.opKey)
  }

  assert.equal(argsHash({ b: 2, a: 1 }), argsHash({ a: 1, b: 2 }))
  assert.equal(canonicalJson({ b: 2, a: 1 }), '{"a":1,"b":2}')

  const H2 = argsHash({ ...base, mode: 'quiz' })
  assert.notEqual(H2, H)
  const changed = bridge.issue({ sessionKey: 'S-1', tool: 'get_lesson_content', callId: 'A', argsHash: H2 })
  assert.equal(changed.decision, 'REJECT')
  assert.equal(changed.opKey, first.opKey)

  const row = ledger.findByCallId('S-1', 'get_lesson_content', 'A')
  ledger.transition(row, 'COMMITTED', { result: { ok: true } })

  const fresh = bridge.issue({ sessionKey: 'S-1', tool: 'get_lesson_content', callId: 'C', argsHash: H })
  assert.equal(fresh.decision, 'ISSUED')
  assert.notEqual(fresh.opKey, first.opKey)
  assert.notEqual(first.opKey, H)

  writeArtifact('U-01', 'keys.json', {
    schema: 'U-01/keys@1',
    sameAttemptIssuedTwice: { decision: second.decision, opKey: second.opKey },
    sameAttemptAcrossThreeRestarts: restarts,
    initialOpKey: first.opKey,
    changedArgsSameAttempt: {
      decision: changed.decision,
      code: changed.code,
      opKeyUnchanged: changed.opKey === first.opKey,
      argsHashChanged: H2 !== H,
    },
    distinctAttemptSameArgsOpKey: fresh.opKey,
    keyIsNotArgsHash: first.opKey !== H && fresh.opKey !== H,
    argsHashOrderInvariant: argsHash({ b: 2, a: 1 }) === argsHash({ a: 1, b: 2 }),
  })
})
