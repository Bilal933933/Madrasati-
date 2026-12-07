import test from 'node:test'
import assert from 'node:assert/strict'
import { BINDING_CODE, resolveBinding } from '../core/binding.mjs'
import { writeArtifact } from './helpers/artifact.mjs'

test('U-05 — binding resolution fails closed with distinct codes', () => {
  const registry = new Map([
    ['ROOT-OK', { studentId: 'STU-1', scope: ['read:own'] }],
  ])

  const cases = [
    {
      name: 'known_root',
      agent: { id: 'AG-1', rootSessionId: 'ROOT-OK' },
      expectedDecision: 'ALLOW',
    },
    {
      name: 'unknown_root',
      agent: { id: 'AG-2', rootSessionId: 'ROOT-FAKE' },
      expectedDecision: 'DENY',
      expectedCode: BINDING_CODE.UNKNOWN_ROOT,
    },
    {
      name: 'missing_agent',
      agent: null,
      expectedDecision: 'DENY',
      expectedCode: BINDING_CODE.NO_AGENT,
    },
    {
      name: 'nested_agent',
      agent: { id: 'AG-3', rootSessionId: 'ROOT-OK', parentSessionId: 'ROOT-OK' },
      expectedDecision: 'DENY',
      expectedCode: BINDING_CODE.NESTED,
    },
  ]

  const decisions = []
  for (const entry of cases) {
    const result = resolveBinding({ agent: entry.agent, registry })
    assert.equal(result.decision, entry.expectedDecision, entry.name)
    if (entry.expectedCode) assert.equal(result.code, entry.expectedCode, entry.name)
    if (entry.expectedDecision === 'DENY') {
      assert.equal(result.binding, undefined, `${entry.name}: no default student`)
    } else {
      assert.equal(result.binding.studentId, 'STU-1')
    }
    decisions.push({ name: entry.name, decision: result.decision, code: result.code ?? null })
  }

  writeArtifact('U-05', 'binding.json', {
    schema: 'U-05/binding@1',
    decisions,
  })
})
