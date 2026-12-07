export const BINDING_CODE = Object.freeze({
  NO_AGENT: 'binding_no_agent',
  NESTED: 'binding_nested',
  UNKNOWN_ROOT: 'binding_unknown_root',
})

function deny(code) {
  return { decision: 'DENY', code }
}

export function resolveBinding({ agent, registry } = {}) {
  if (!agent || !agent.id) return deny(BINDING_CODE.NO_AGENT)
  if (agent.parentSessionId) return deny(BINDING_CODE.NESTED)

  const entry = registry instanceof Map
    ? registry.get(agent.rootSessionId)
    : registry?.[agent.rootSessionId]

  if (!entry) return deny(BINDING_CODE.UNKNOWN_ROOT)

  return {
    decision: 'ALLOW',
    binding: { studentId: entry.studentId, scope: entry.scope },
  }
}
