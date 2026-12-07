import test from 'node:test'
import assert from 'node:assert/strict'
import { RESOLUTION, resolveOutcome } from '../core/resolve.mjs'
import { writeArtifact } from './helpers/artifact.mjs'

test('U-04 — reconciliation never produces an execute outcome', () => {
  const cases = [
    {
      name: 'stored_result_present',
      input: { storedResult: { present: true, value: { saved: true } } },
      expected: RESOLUTION.RESOLVED_REPLAY,
    },
    {
      name: 'stored_result_wins_over_evidence',
      input: {
        storedResult: { present: true, value: { saved: true } },
        evidence: { kind: 'proven_not_executed', verifiedBy: 'os-log' },
      },
      expected: RESOLUTION.RESOLVED_REPLAY,
    },
    {
      name: 'no_result_no_evidence',
      input: {},
      expected: RESOLUTION.ESCALATED,
    },
    {
      name: 'partial_evidence',
      input: { evidence: { kind: 'partial', verifiedBy: 'os-log' } },
      expected: RESOLUTION.ESCALATED,
    },
    {
      name: 'explicit_non_execution_evidence',
      input: { evidence: { kind: 'proven_not_executed', verifiedBy: 'ledger-cross-check' } },
      expected: RESOLUTION.RESOLVED_CONFIRMED,
    },
    {
      name: 'proven_without_verifier',
      input: { evidence: { kind: 'proven_not_executed' } },
      expected: RESOLUTION.ESCALATED,
    },
  ]

  const decisions = []
  for (const entry of cases) {
    const result = resolveOutcome(entry.input)
    assert.equal(result.decision, entry.expected, entry.name)
    assert.notEqual(result.decision, 'EXECUTE')
    decisions.push({ name: entry.name, decision: result.decision, reason: result.reason })
  }

  assert.deepEqual(
    Object.values(RESOLUTION).sort(),
    ['ESCALATED', 'RESOLVED_CONFIRMED', 'RESOLVED_REPLAY'],
  )

  writeArtifact('U-04', 'decisions.json', {
    schema: 'U-04/decisions@1',
    allowedOutcomes: Object.values(RESOLUTION),
    hasExecuteOutcome: Object.values(RESOLUTION).includes('EXECUTE'),
    decisions,
  })
})
