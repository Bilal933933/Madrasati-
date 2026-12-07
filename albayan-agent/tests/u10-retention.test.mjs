import test from 'node:test'
import assert from 'node:assert/strict'
import { RETENTION_ACTION, planRetention } from '../core/retention.mjs'
import { writeArtifact } from './helpers/artifact.mjs'

test('U-10 — retention calculator applies 30/365 boundaries and is idempotent', () => {
  const cases = [
    { ageDays: 10, expected: RETENTION_ACTION.KEEP },
    { ageDays: 29.9, expected: RETENTION_ACTION.KEEP },
    { ageDays: 30, expected: RETENTION_ACTION.DELETE_CONTENT },
    { ageDays: 31, expected: RETENTION_ACTION.DELETE_CONTENT },
    { ageDays: 365, expected: RETENTION_ACTION.DELETE_ALL },
    { ageDays: 400, expected: RETENTION_ACTION.DELETE_ALL },
  ]

  const table = []
  for (const entry of cases) {
    const first = planRetention({ ageDays: entry.ageDays })
    const second = planRetention({ ageDays: entry.ageDays })
    assert.equal(first.action, entry.expected, `age ${entry.ageDays}`)
    assert.deepEqual(first, second, `age ${entry.ageDays}: not idempotent`)
    table.push({ ageDays: entry.ageDays, action: first.action, audit: first.audit })
  }

  const afterContentDelete = planRetention({ ageDays: 31, contentDeleted: true })
  assert.equal(afterContentDelete.action, RETENTION_ACTION.NOOP_METADATA_KEPT)
  assert.deepEqual(
    planRetention({ ageDays: 31, contentDeleted: true }),
    afterContentDelete,
  )

  const afterFullDelete = planRetention({ ageDays: 400, fullyDeleted: true })
  assert.equal(afterFullDelete.action, RETENTION_ACTION.NOOP_ALREADY_DELETED)

  assert.throws(() => planRetention({ ageDays: -1 }), TypeError)
  assert.throws(() => planRetention({ ageDays: Number.NaN }), TypeError)

  writeArtifact('U-10', 'retention.json', {
    schema: 'U-10/retention@1',
    boundaries: { transcriptDaysInclusive: 30, operationalDaysInclusive: 365 },
    table,
    afterContentDelete: afterContentDelete.action,
    afterFullDelete: afterFullDelete.action,
  })
})
