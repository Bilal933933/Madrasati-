import test from 'node:test'
import assert from 'node:assert/strict'
import { guardToolResult } from '../core/tool-result-guard.mjs'
import { writeArtifact } from './helpers/artifact.mjs'

test('U-08 — tool results carrying identity are rejected whole, never sanitized', () => {
  const dirty = {
    lessonId: 'L-1',
    studentName: 'أحمد علي',
    email: 'student@example.com',
    blocks: [{ type: 'text', text: 'محتوى الدرس' }],
  }
  const dirtyDecision = guardToolResult({ tool: 'get_lesson_content', result: dirty })

  assert.equal(dirtyDecision.decision, 'REJECT')
  assert.equal(dirtyDecision.code, 'tool_result_identity_leak')
  assert.equal('result' in dirtyDecision, false)
  assert.ok(dirtyDecision.fields.some(field => field.kind === 'identity_key'))
  assert.ok(dirtyDecision.fields.some(field => field.kind === 'pii_value'))

  const clean = {
    lessonId: 'L-1',
    title: 'الجبر',
    blocks: [{ type: 'text', text: 'المعادلات من الدرجة الأولى' }],
    citations: [],
  }
  assert.equal(guardToolResult({ tool: 'get_lesson_content', result: clean }).decision, 'ACCEPT')

  const phoneLeak = {
    lessonId: 'L-1',
    title: 'الجبر',
    blocks: [{ type: 'text', text: 'اتصل على 01012345678' }],
    citations: [],
  }
  const phoneDecision = guardToolResult({ tool: 'get_lesson_content', result: phoneLeak })
  assert.equal(phoneDecision.decision, 'REJECT')
  assert.ok(phoneDecision.fields.some(field => field.kind === 'pii_value'))

  const unknownTool = guardToolResult({ tool: 'bash', result: { ok: true } })
  assert.equal(unknownTool.decision, 'REJECT')
  assert.equal(unknownTool.code, 'unknown_tool')

  writeArtifact('U-08', 'guard.json', {
    schema: 'U-08/guard@1',
    dirty: { decision: dirtyDecision.decision, code: dirtyDecision.code, fields: dirtyDecision.fields },
    clean: { decision: 'ACCEPT' },
    phoneLeak: { decision: phoneDecision.decision, fields: phoneDecision.fields },
    unknownTool,
    passesResultPayloadThrough: 'result' in dirtyDecision,
  })
})
