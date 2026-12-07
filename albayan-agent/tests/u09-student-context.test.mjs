import test from 'node:test'
import assert from 'node:assert/strict'
import { buildStudentContext } from '../core/student-context.mjs'
import { writeArtifact } from './helpers/artifact.mjs'

test('U-09 — student context contains academic data only', () => {
  const profile = {
    student: {
      id: 'STU-SECRET-1',
      name: 'أحمد علي',
      email: 'ahmed@example.com',
      phone: '+201234567890',
    },
    placement: {
      stageName: 'المرحلة الابتدائية',
      gradeName: 'الصف الخامس',
      currentSubjectName: 'الرياضيات',
      termName: 'الفصل الأول',
    },
    progress: { completedCount: 12 },
    performance: { averageScore: 87 },
    weakAreas: [{ lessonTitle: 'الكسور', errorCount: 3 }],
  }

  const { text, droppedFields } = buildStudentContext(profile)

  const identityValues = ['أحمد علي', 'ahmed@example.com', '+201234567890', 'STU-SECRET-1']
  for (const value of identityValues) {
    assert.equal(text.includes(value), false, `leaked: ${value}`)
  }

  assert.ok(text.includes('الصف الخامس'))
  assert.ok(text.includes('الرياضيات'))
  assert.ok(text.includes('الفصل الأول'))
  assert.ok(text.includes('الكسور'))
  assert.deepEqual([...droppedFields].sort(), ['email', 'id', 'name', 'phone'])

  writeArtifact('U-09', 'context.json', {
    schema: 'U-09/context@1',
    text,
    droppedFields,
    identityValueCount: identityValues.length,
    leakedIdentityValues: identityValues.filter(value => text.includes(value)),
  })
})
