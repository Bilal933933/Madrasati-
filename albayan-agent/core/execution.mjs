import { STATE } from './ledger-state.mjs'

export function checkExecution({ ledger, sessionKey, tool, opKey, argsHash }) {
  const row = ledger.findByOpKey(sessionKey, tool, opKey)
  if (!row) {
    return { decision: 'NOT_FOUND', code: 'op_key_unknown', status: 404 }
  }

  if (row.argsHash !== argsHash) {
    return {
      decision: 'REJECT',
      code: 'op_key_conflict',
      status: 409,
      opKey,
      securityEvent: { type: 'op_key_conflict', severity: 'high', sessionKey, tool, opKey },
    }
  }

  switch (row.status) {
    case STATE.COMMITTED:
      if (row.result === undefined) {
        return { decision: 'ESCALATED', code: 'committed_without_result', status: 500, opKey }
      }
      return { decision: 'REPLAY', result: row.result, opKey }
    case STATE.RESOLVED_REPLAY:
      if (row.result === undefined) {
        return { decision: 'ESCALATED', code: 'replay_without_result', status: 500, opKey }
      }
      return { decision: 'REPLAY', result: row.result, opKey }
    case STATE.PENDING:
      return { decision: 'PENDING', status: 409, opKey }
    case STATE.OUTCOME_UNKNOWN:
      return { decision: 'RESOLVE_FIRST', status: 409, opKey }
    case STATE.RESOLVED_CONFIRMED:
      return { decision: 'EXECUTE', opKey, row }
    case STATE.ESCALATED:
      return { decision: 'ESCALATED', status: 409, opKey }
    default:
      return { decision: 'ESCALATED', code: 'unknown_state', status: 500, opKey }
  }
}
