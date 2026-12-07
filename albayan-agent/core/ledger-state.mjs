export const STATE = Object.freeze({
  PENDING: 'PENDING',
  COMMITTED: 'COMMITTED',
  OUTCOME_UNKNOWN: 'OUTCOME_UNKNOWN',
  RESOLVED_REPLAY: 'RESOLVED_REPLAY',
  RESOLVED_CONFIRMED: 'RESOLVED_CONFIRMED',
  ESCALATED: 'ESCALATED',
})

export const TRANSITIONS = Object.freeze({
  PENDING: Object.freeze([STATE.COMMITTED, STATE.OUTCOME_UNKNOWN]),
  COMMITTED: Object.freeze([]),
  OUTCOME_UNKNOWN: Object.freeze([STATE.RESOLVED_REPLAY, STATE.RESOLVED_CONFIRMED, STATE.ESCALATED]),
  RESOLVED_REPLAY: Object.freeze([]),
  RESOLVED_CONFIRMED: Object.freeze([STATE.COMMITTED]),
  ESCALATED: Object.freeze([]),
})

export const STATES = Object.freeze(Object.keys(TRANSITIONS))

export class TransitionError extends Error {
  constructor(from, to) {
    super(`illegal ledger transition: ${from} -> ${to}`)
    this.name = 'TransitionError'
    this.from = from
    this.to = to
  }
}

export function canTransition(from, to) {
  return (TRANSITIONS[from] ?? []).includes(to)
}

export function assertTransition(from, to) {
  if (!canTransition(from, to)) throw new TransitionError(from, to)
  return true
}
