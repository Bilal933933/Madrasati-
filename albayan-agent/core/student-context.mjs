const IDENTITY_KEYS = new Set([
  'id', 'studentid', 'name', 'email', 'phone', 'mobile', 'nationalid',
  'address', 'birthdate', 'parentphone',
])

function normalizedKey(key) {
  return String(key).replace(/[_-]/g, '').toLowerCase()
}

export function buildStudentContext(profile = {}) {
  const droppedFields = []
  const student = profile.student ?? {}

  for (const key of Object.keys(student)) {
    if (IDENTITY_KEYS.has(normalizedKey(key))) droppedFields.push(key)
  }

  const placement = profile.placement ?? {}
  const performance = profile.performance ?? {}
  const progress = profile.progress ?? {}
  const weakAreas = Array.isArray(profile.weakAreas) ? profile.weakAreas : []

  const lines = []
  const grade = [placement.stageName, placement.gradeName].filter(Boolean).join(' - ')
  lines.push(`- المرحلة: ${grade || 'غير محددة'}`)
  if (placement.currentSubjectName) lines.push(`- المادة: ${placement.currentSubjectName}`)
  if (placement.termName) lines.push(`- الفصل: ${placement.termName}`)
  lines.push(`- الدروس المكتملة: ${Number.isFinite(progress.completedCount) ? progress.completedCount : 0}`)
  if (Number.isFinite(performance.averageScore)) {
    lines.push(`- متوسط الدرجات: ${performance.averageScore}`)
  }
  if (weakAreas.length > 0) {
    lines.push('- مواضيع ضعيفة:')
    for (const area of weakAreas) {
      lines.push(`  - ${area.lessonTitle} (${area.errorCount} أخطاء)`)
    }
  }

  return { text: lines.join('\n'), droppedFields }
}
