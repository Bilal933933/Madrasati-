import { randomUUID } from 'node:crypto'
import { STATE } from './ledger-state.mjs'
import { selectOpenIntent } from './resolve.mjs'

export function createOpKeyBridge({
  ledger,
  idFactory = randomUUID,
  now = () => new Date().toISOString(),
} = {}) {
  if (!ledger) throw new Error('ledger is required')

  const event = (type, fields) => ({ type, severity: 'high', at: now(), ...fields })

  function issue({ sessionKey, tool, callId, argsHash }) {
    if (!sessionKey || !tool || !callId || !argsHash) {
      throw new Error('issue requires sessionKey, tool, callId, argsHash')
    }

    const byCall = ledger.findByCallId(sessionKey, tool, callId)
    if (byCall) {
      if (byCall.argsHash !== argsHash) {
        return {
          decision: 'REJECT',
          code: 'op_key_conflict',
          status: 409,
          opKey: byCall.opKey,
          securityEvent: event('op_key_conflict', { sessionKey, tool, opKey: byCall.opKey }),
        }
      }
      return { decision: 'REUSED', opKey: byCall.opKey, row: byCall }
    }

    const selected = selectOpenIntent(ledger.openIntents(sessionKey, tool))
    if (selected.decision === 'ESCALATED') {
      return {
        decision: 'ESCALATED',
        code: 'op_key_ambiguous',
        status: 409,
        securityEvent: event('op_key_ambiguous', {
          sessionKey,
          tool,
          openIntents: selected.securityEvent.openIntents,
        }),
      }
    }

    if (selected.decision === 'UNIQUE') {
      const row = selected.intent
      if (row.argsHash !== argsHash) {
        return {
          decision: 'REJECT',
          code: 'op_key_conflict',
          status: 409,
          opKey: row.opKey,
          securityEvent: event('op_key_conflict', { sessionKey, tool, opKey: row.opKey }),
        }
      }
      ledger.recordAttempt(row, { callId, argsHash })
      return { decision: 'REUSED', opKey: row.opKey, row }
    }

    const opKey = idFactory()
    const row = ledger.insert({
      sessionKey,
      tool,
      opKey,
      argsHash,
      status: STATE.PENDING,
      attempts: [{ callId, argsHash, at: now() }],
    })
    return { decision: 'ISSUED', opKey, row }
  }

  return { issue }
}
