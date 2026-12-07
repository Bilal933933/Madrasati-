import test from 'node:test'
import assert from 'node:assert/strict'
import {
  IDENTITY_FIELDS, TOOL_CONTRACTS, TOOL_TIMEOUT_MS,
  auditToolContracts, collectSchemaKeys, normalizeKey,
} from '../core/tool-contracts.mjs'
import { writeArtifact } from './helpers/artifact.mjs'

test('U-07 — five tool contracts declare timeouts and expose no identity fields', () => {
  assert.equal(TOOL_CONTRACTS.length, 5)

  const audit = auditToolContracts()
  assert.equal(audit.decision, 'PASS')
  assert.deepEqual(audit.findings, [])

  for (const tool of TOOL_CONTRACTS) {
    assert.equal(tool.timeoutMs, TOOL_TIMEOUT_MS)
    assert.equal(tool.timeoutMs, 20000)
    for (const key of collectSchemaKeys(tool.inputSchema)) {
      assert.equal(IDENTITY_FIELDS.has(normalizeKey(key)), false, `${tool.name}:${key}`)
    }
    for (const key of collectSchemaKeys(tool.outputSchema)) {
      assert.equal(IDENTITY_FIELDS.has(normalizeKey(key)), false, `${tool.name}:${key}`)
    }
  }

  const tampered = JSON.parse(JSON.stringify(TOOL_CONTRACTS))
  tampered[0].timeoutMs = 0
  tampered[1].inputSchema.properties.studentId = { type: 'string' }
  const badAudit = auditToolContracts(tampered)
  assert.equal(badAudit.decision, 'FAIL')
  assert.ok(badAudit.findings.some(f => f.code === 'timeout'))
  assert.ok(badAudit.findings.some(f => f.code === 'identity_field'))

  writeArtifact('U-07', 'contracts.json', {
    schema: 'U-07/contracts@1',
    toolCount: TOOL_CONTRACTS.length,
    audit,
    timeouts: TOOL_CONTRACTS.map(tool => ({ name: tool.name, timeoutMs: tool.timeoutMs })),
    inputSchemas: TOOL_CONTRACTS.map(tool => ({ name: tool.name, schema: tool.inputSchema })),
    outputSchemas: TOOL_CONTRACTS.map(tool => ({ name: tool.name, schema: tool.outputSchema })),
    negativeControl: badAudit,
  })
})
