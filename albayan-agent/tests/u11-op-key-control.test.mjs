import test from 'node:test'
import assert from 'node:assert/strict'
import { argsHash } from '../core/canonical.mjs'
import { Ledger } from '../core/ledger.mjs'
import { createOpKeyBridge } from '../core/op-key.mjs'
import {
  OPERATION_KEY_FIELDS, TOOL_CONTRACTS,
  collectSchemaKeys, normalizeKey, validateToolArgs,
} from '../core/tool-contracts.mjs'
import { writeArtifact } from './helpers/artifact.mjs'

test('U-11 — the model cannot choose, inject, or infer op_key', () => {
  for (const tool of TOOL_CONTRACTS) {
    for (const key of collectSchemaKeys(tool.inputSchema)) {
      assert.equal(OPERATION_KEY_FIELDS.has(normalizeKey(key)), false, `${tool.name}:${key}`)
    }
  }

  const explicit = validateToolArgs('save_lesson_progress', {
    lessonId: 'L-1', status: 'completed', op_key: 'K-ATTACK',
  })
  assert.equal(explicit.decision, 'REJECT')
  assert.equal(explicit.code, 'op_key_not_allowed')

  const alias = validateToolArgs('save_lesson_progress', {
    lessonId: 'L-1', status: 'completed', operation_id: 'K-ATTACK',
  })
  assert.equal(alias.code, 'op_key_not_allowed')

  const H = argsHash({ lessonId: 'L-1', status: 'completed' })
  let issued = 0
  const ledger = new Ledger()
  const bridge = createOpKeyBridge({
    ledger,
    idFactory: () => { issued += 1; return `K-${issued}` },
  })

  const first = bridge.issue({ sessionKey: 'S-1', tool: 'save_lesson_progress', callId: 'A', argsHash: H })
  ledger.transition(
    ledger.findByOpKey('S-1', 'save_lesson_progress', first.opKey),
    'COMMITTED',
    { result: { saved: true } },
  )
  const second = bridge.issue({ sessionKey: 'S-1', tool: 'save_lesson_progress', callId: 'B', argsHash: H })

  assert.equal(first.decision, 'ISSUED')
  assert.equal(second.decision, 'ISSUED')
  assert.notEqual(second.opKey, first.opKey)
  assert.notEqual(first.opKey, H)
  assert.equal(issued, 2)

  const ledger2 = new Ledger()
  let issued2 = 0
  const bridge2 = createOpKeyBridge({ ledger: ledger2, idFactory: () => `K2-${++issued2}` })
  const x = bridge2.issue({ sessionKey: 'S-1', tool: 'get_lesson_content', callId: 'X', argsHash: H })
  const y = bridge2.issue({ sessionKey: 'S-1', tool: 'get_lesson_content', callId: 'X', argsHash: H })
  assert.equal(x.opKey, y.opKey)
  assert.equal(issued2, 1)

  writeArtifact('U-11', 'op-key-control.json', {
    schema: 'U-11/op-key-control@1',
    schemasWithoutKeyField: TOOL_CONTRACTS.map(tool => tool.name),
    explicitInjection: explicit,
    aliasInjection: alias,
    identicalArgsViaTwoPaths: { first: first.opKey, second: second.opKey, differ: first.opKey !== second.opKey },
    keyEqualsArgsHash: first.opKey === H,
    sameAttemptIssuedTwice: { x: x.opKey, y: y.opKey, same: x.opKey === y.opKey },
    keyFactoryCalls: { firstPath: issued, secondPath: issued2 },
  })
})
