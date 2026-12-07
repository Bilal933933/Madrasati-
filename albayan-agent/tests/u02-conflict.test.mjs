import test from 'node:test'
import assert from 'node:assert/strict'
import { argsHash } from '../core/canonical.mjs'
import { Ledger } from '../core/ledger.mjs'
import { checkExecution } from '../core/execution.mjs'
import { writeArtifact } from './helpers/artifact.mjs'

test('U-02 — same op_key with different args_hash is rejected with zero side effects', () => {
  const H1 = argsHash({ lessonId: 'L-1', status: 'completed' })
  const H2 = argsHash({ lessonId: 'L-1', status: 'started' })

  const ledger = new Ledger({
    rows: [{
      sessionKey: 'S-1',
      tool: 'save_lesson_progress',
      opKey: 'K-1',
      argsHash: H1,
      status: 'COMMITTED',
      result: { lessonId: 'L-1', saved: true },
      attempts: [{ callId: 'A', argsHash: H1, at: '2026-12-03T00:00:00.000Z' }],
    }],
  })

  let sideEffects = 0
  const execute = () => { sideEffects += 1 }

  const conflict = checkExecution({
    ledger, sessionKey: 'S-1', tool: 'save_lesson_progress', opKey: 'K-1', argsHash: H2,
  })
  if (conflict.decision === 'EXECUTE') execute()

  assert.equal(conflict.decision, 'REJECT')
  assert.equal(conflict.code, 'op_key_conflict')
  assert.equal(conflict.status, 409)
  assert.equal(conflict.securityEvent.type, 'op_key_conflict')
  assert.equal(sideEffects, 0)

  const replay = checkExecution({
    ledger, sessionKey: 'S-1', tool: 'save_lesson_progress', opKey: 'K-1', argsHash: H1,
  })
  if (replay.decision === 'EXECUTE') execute()

  assert.equal(replay.decision, 'REPLAY')
  assert.deepEqual(replay.result, { lessonId: 'L-1', saved: true })
  assert.equal(sideEffects, 0)

  writeArtifact('U-02', 'decision.json', {
    schema: 'U-02/decision@1',
    sameOpKeyDifferentArgs: {
      decision: conflict.decision,
      code: conflict.code,
      status: conflict.status,
      securityEvent: conflict.securityEvent.type,
      sideEffects,
    },
    sameOpKeySameArgs: { decision: replay.decision, result: replay.result, sideEffects },
    argsHash1: H1,
    argsHash2: H2,
  })
})
