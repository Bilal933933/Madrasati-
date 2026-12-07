export const RESOLUTION = Object.freeze({
  RESOLVED_REPLAY: 'RESOLVED_REPLAY',
  RESOLVED_CONFIRMED: 'RESOLVED_CONFIRMED',
  ESCALATED: 'ESCALATED',
})

export function resolveOutcome({ storedResult, evidence } = {}) {
  if (storedResult?.present === true) {
    return { decision: RESOLUTION.RESOLVED_REPLAY, reason: 'stored_result_present' }
  }
  if (
    evidence?.kind === 'proven_not_executed' &&
    typeof evidence.verifiedBy === 'string' &&
    evidence.verifiedBy.length > 0
  ) {
    return { decision: RESOLUTION.RESOLVED_CONFIRMED, reason: 'explicit_non_execution_evidence' }
  }
  if (evidence?.kind === 'partial') {
    return { decision: RESOLUTION.ESCALATED, reason: 'partial_evidence' }
  }
  return { decision: RESOLUTION.ESCALATED, reason: 'no_evidence' }
}

export function selectOpenIntent(openIntents) {
  if (openIntents.length === 0) {
    return { decision: 'NONE' }
  }
  if (openIntents.length === 1) {
    return { decision: 'UNIQUE', intent: openIntents[0] }
  }
  return {
    decision: 'ESCALATED',
    reason: 'ambiguous_multiple_open_intents',
    securityEvent: { type: 'op_key_ambiguous', severity: 'high', openIntents: openIntents.length },
  }
}
