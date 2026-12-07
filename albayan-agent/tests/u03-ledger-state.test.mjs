import test from 'node:test'
import assert from 'node:assert/strict'
import {
  STATE, STATES, TransitionError, assertTransition, canTransition,
} from '../core/ledger-state.mjs'
import { Ledger } from '../core/ledger.mjs'
import { writeArtifact } from './helpers/artifact.mjs'

const EXPECTED_ALLOWED = [
  [STATE.PENDING, STATE.COMMITTED],
  [STATE.PENDING, STATE.OUTCOME_UNKNOWN],
  [STATE.OUTCOME_UNKNOWN, STATE.RESOLVED_REPLAY],
  [STATE.OUTCOME_UNKNOWN, STATE.RESOLVED_CONFIRMED],
  [STATE.OUTCOME_UNKNOWN, STATE.ESCALATED],
  [STATE.RESOLVED_CONFIRMED, STATE.COMMITTED],
]

const FORBIDDEN = [
  [STATE.OUTCOME_UNKNOWN, STATE.COMMITTED],
  [STATE.OUTCOME_UNKNOWN, STATE.PENDING],
  [STATE.COMMITTED, STATE.PENDING],
  [STATE.COMMITTED, STATE.OUTCOME_UNKNOWN],
  [STATE.ESCALATED, STATE.COMMITTED],
  [STATE.RESOLVED_REPLAY, STATE.COMMITTED],
  [STATE.PENDING, STATE.RESOLVED_REPLAY],
  [STATE.PENDING, STATE.ESCALATED],
]

test('U-03 — ledger state machine rejects every unlisted transition explicitly', () => {
  const matrix = []
  const allowed = []

  for (const from of STATES) {
    for (const to of STATES) {
      const verdict = canTransition(from, to) ? 'ALLOW' : 'DENY'
      matrix.push({ from, to, verdict })
      if (verdict === 'ALLOW') allowed.push(`${from}->${to}`)
    }
  }

  const expected = EXPECTED_ALLOWED.map(([from, to]) => `${from}->${to}`)
  assert.deepEqual([...allowed].sort(), [...expected].sort())

  for (const [from, to] of FORBIDDEN) {
    assert.equal(canTransition(from, to), false)
    assert.throws(() => assertTransition(from, to), TransitionError)
  }

  assert.equal(STATES.includes('EXECUTE'), false)
  assert.equal(canTransition(STATE.OUTCOME_UNKNOWN, 'EXECUTE'), false)

  const ledger = new Ledger({
    rows: [{
      sessionKey: 'S-1', tool: 'get_lesson_content', opKey: 'K-1', argsHash: 'H1',
      status: STATE.OUTCOME_UNKNOWN, attempts: [],
    }],
  })
  const row = ledger.findByOpKey('S-1', 'get_lesson_content', 'K-1')
  assert.throws(() => ledger.transition(row, STATE.COMMITTED), TransitionError)
  assert.equal(row.status, STATE.OUTCOME_UNKNOWN)

  writeArtifact('U-03', 'transitions.json', {
    schema: 'U-03/transitions@1',
    states: STATES,
    allowed: allowed.sort(),
    forbidden: FORBIDDEN.map(([from, to]) => `${from}->${to}`),
    matrix,
  })
})
