export const RETENTION_POLICY = Object.freeze({
  TRANSCRIPT_DAYS: 30,
  OPERATIONAL_DAYS: 365,
})

export const RETENTION_ACTION = Object.freeze({
  KEEP: 'KEEP',
  DELETE_CONTENT: 'DELETE_CONTENT',
  DELETE_ALL: 'DELETE_ALL',
  NOOP_METADATA_KEPT: 'NOOP_METADATA_KEPT',
  NOOP_ALREADY_DELETED: 'NOOP_ALREADY_DELETED',
})

export function planRetention({ ageDays, contentDeleted = false, fullyDeleted = false } = {}) {
  if (typeof ageDays !== 'number' || !Number.isFinite(ageDays) || ageDays < 0) {
    throw new TypeError('ageDays must be a non-negative finite number')
  }

  if (fullyDeleted) {
    return { action: RETENTION_ACTION.NOOP_ALREADY_DELETED, audit: false }
  }
  if (ageDays >= RETENTION_POLICY.OPERATIONAL_DAYS) {
    return { action: RETENTION_ACTION.DELETE_ALL, audit: true }
  }
  if (ageDays >= RETENTION_POLICY.TRANSCRIPT_DAYS) {
    return contentDeleted
      ? { action: RETENTION_ACTION.NOOP_METADATA_KEPT, audit: false }
      : { action: RETENTION_ACTION.DELETE_CONTENT, audit: false }
  }
  return { action: RETENTION_ACTION.KEEP, audit: false }
}
