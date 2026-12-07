import { STATE, assertTransition } from './ledger-state.mjs'

const OPEN_STATES = new Set([STATE.PENDING, STATE.OUTCOME_UNKNOWN])

function triple(row) {
  return `${row.sessionKey}\u0000${row.tool}\u0000${row.opKey}`
}

export class Ledger {
  #rows = []
  #now

  constructor({ rows = [], now = () => new Date().toISOString() } = {}) {
    this.#now = now
    for (const row of rows) this.insert(row)
  }

  insert(row) {
    const key = triple(row)
    if (this.#rows.some(existing => triple(existing) === key)) {
      throw new Error('duplicate ledger key (sessionKey, tool, opKey)')
    }
    const stored = {
      attempts: [],
      result: undefined,
      createdAt: this.#now(),
      ...row,
      attempts: [...(row.attempts ?? [])],
    }
    this.#rows.push(stored)
    return stored
  }

  rows() {
    return this.#rows.map(row => ({ ...row, attempts: row.attempts.map(attempt => ({ ...attempt })) }))
  }

  snapshot() {
    return this.rows()
  }

  findByCallId(sessionKey, tool, callId) {
    return this.#rows.find(row =>
      row.sessionKey === sessionKey &&
      row.tool === tool &&
      row.attempts.some(attempt => attempt.callId === callId))
  }

  findByOpKey(sessionKey, tool, opKey) {
    return this.#rows.find(row =>
      row.sessionKey === sessionKey &&
      row.tool === tool &&
      row.opKey === opKey)
  }

  openIntents(sessionKey, tool) {
    return this.#rows.filter(row =>
      row.sessionKey === sessionKey &&
      row.tool === tool &&
      OPEN_STATES.has(row.status))
  }

  recordAttempt(row, { callId, argsHash }) {
    if (row.attempts.some(attempt => attempt.callId === callId)) return row
    row.attempts.push({ callId, argsHash, at: this.#now() })
    return row
  }

  transition(row, next, patch = {}) {
    assertTransition(row.status, next)
    row.status = next
    Object.assign(row, patch)
    return row
  }
}
