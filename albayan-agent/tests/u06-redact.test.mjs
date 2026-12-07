import test from 'node:test'
import assert from 'node:assert/strict'
import { createRedactor } from '../core/redact.mjs'
import { writeArtifact } from './helpers/artifact.mjs'

const SECRET = 'unit-test-session-secret-0001'

const CORPUS = [
  { id: 'arabic_name', text: 'الطالب أحمد علي في الصف الخامس', leak: 'أحمد علي' },
  { id: 'english_name', text: 'Student Ahmed Ali joined the class', leak: 'Ahmed Ali' },
  { id: 'phone', text: 'اتصل على +201234567890 غدًا', leak: '+201234567890' },
  { id: 'email', text: 'البريد student@example.com مسجل', leak: 'student@example.com' },
  { id: 'national_id', text: 'رقم الهوية 30101011234567 مسجل', leak: '30101011234567' },
  { id: 'address', text: 'يعيش في شارع النيل 15، القاهرة', leak: 'شارع النيل 15، القاهرة' },
]

const TOKEN_RE = /\[(?:PERSON|PHONE|EMAIL|NATIONAL_ID|ADDRESS)_[0-9a-f]{8}\]/

test('U-06 — redaction removes PII, is idempotent, and keeps stable per-session tokens', () => {
  const redactor = createRedactor({ sessionSecret: SECRET })
  const results = []

  for (const entry of CORPUS) {
    const output = redactor.redact(entry.text)
    assert.equal(output.includes(entry.leak), false, `${entry.id}: original leaked`)
    assert.match(output, TOKEN_RE, `${entry.id}: no token produced`)
    assert.equal(redactor.redact(output), output, `${entry.id}: not idempotent`)
    assert.equal(redactor.redact(entry.text), output, `${entry.id}: unstable token`)

    results.push({
      id: entry.id,
      inputMasked: entry.text.replace(entry.leak, '«PII»'),
      output,
      leakFree: !output.includes(entry.leak),
      idempotent: redactor.redact(output) === output,
      stable: redactor.redact(entry.text) === output,
    })
  }

  const nameText = 'الطالب أحمد علي في الصف الخامس'
  const otherSession = createRedactor({ sessionSecret: 'another-session-secret-0002' })
  assert.notEqual(redactor.redact(nameText), otherSession.redact(nameText))

  const cleanAcademic = 'المعادلات من الدرجة الأولى وحل المسائل'
  assert.equal(redactor.redact(cleanAcademic), cleanAcademic)

  writeArtifact('U-06', 'redaction.json', {
    schema: 'U-06/redaction@1',
    cases: results,
    crossSessionTokenDiffers: redactor.redact(nameText) !== otherSession.redact(nameText),
    cleanAcademicTextUnchanged: redactor.redact(cleanAcademic) === cleanAcademic,
    rawOriginalsStored: false,
  })
})
