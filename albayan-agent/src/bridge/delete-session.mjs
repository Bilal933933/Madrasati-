import { spawnSync } from 'node:child_process'
import { closeSync, existsSync, fsyncSync, mkdirSync, openSync, readdirSync, rmSync, writeSync } from 'node:fs'
import { dirname, join } from 'node:path'
import { deletionPlan, deletionTargets } from '../../core/deletion.mjs'
import { lineageOf } from './lineage.mjs'

/**
 * The bridge-side execution of the deletion procedure proven in V-08.
 *
 * Ordering and failure semantics:
 *   - every target is deterministic from the session id, so a retry after a
 *     crash re-derives the same paths and completes the work;
 *   - the caller deletes the database row only after `DELETED` comes back, so
 *     a partial run never reports success while bytes remain;
 *   - a `NOT_FOUND` result is success, not an error: it is the expected answer
 *     on retry and for threads created before the runtime existed.
 */

class BridgeError extends Error {
  constructor (code, status, message, details = undefined) {
    super(message)
    this.name = 'BridgeError'
    this.code = code
    this.status = status
    this.details = details
  }
}

function fsyncDir (path) {
  try {
    const fd = openSync(path, 'r')
    try { fsyncSync(fd) } finally { closeSync(fd) }
  } catch { /* best-effort: not every filesystem allows directory fsync */ }
}

function findSessionDirs (sessionsRoot, sessionId) {
  if (!existsSync(sessionsRoot)) return []
  const found = []
  for (const bucket of readdirSync(sessionsRoot, { withFileTypes: true })) {
    if (!bucket.isDirectory() || bucket.isSymbolicLink()) continue
    const candidate = join(sessionsRoot, bucket.name, sessionId)
    if (existsSync(candidate)) found.push(candidate)
  }
  return found
}

function sessionLocked (sessionDir) {
  const lock = join(sessionDir, 'session.lock')
  if (!existsSync(lock)) return false
  const probe = spawnSync('flock', ['-n', lock, 'true'], { timeout: 2000 })
  if (probe.error !== undefined) return false
  return probe.status === 1
}

function acquireDeletionLock (stateDir, sessionId) {
  const locks = join(stateDir, 'locks')
  mkdirSync(locks, { recursive: true, mode: 0o700 })
  const path = join(locks, `delete-${sessionId}.lock`)
  try {
    const fd = openSync(path, 'wx', 0o600)
    try { writeSync(fd, `${process.pid} ${new Date().toISOString()}\n`) } finally { closeSync(fd) }
  } catch (error) {
    if (error?.code === 'EEXIST') {
      throw new BridgeError('SESSION_BUSY', 409, 'a deletion for this session is already running')
    }
    throw error
  }
  return () => { try { rmSync(path, { force: true }) } catch { /* already gone */ } }
}

export async function deleteSession ({
  dshHome,
  spillRoot,
  stateDir,
  sessionId,
  requestId,
  lineage = undefined,
}) {
  if (dshHome === '/' || spillRoot === '/') throw new BridgeError('CONFIG', 500, 'refusing to delete from /')

  const release = acquireDeletionLock(stateDir, sessionId)
  try {
    const tree = lineage ?? await lineageOf({ sessionsRoot: join(dshHome, 'sessions'), sessionId })
    let dirs = tree.members.map(member => member.sessionDir)
    if (!tree.found) dirs = findSessionDirs(join(dshHome, 'sessions'), sessionId)

    for (const dir of dirs) {
      if (sessionLocked(dir)) {
        throw new BridgeError('SESSION_BUSY', 409, 'the session is open by a live runtime', { sessionDir: dir })
      }
    }

    const plans = tree.found
      ? tree.members.map(member => deletionPlan({
        dshHome,
        spillRoot,
        sessionId: member.sessionId,
        sessionDir: member.sessionDir,
      }))
      : dirs.map(dir => deletionPlan({ dshHome, spillRoot, sessionId, sessionDir: dir }))
    if (plans.length === 0) plans.push(deletionPlan({ dshHome, spillRoot, sessionId }))

    const targets = plans.flatMap(plan => deletionTargets(plan))
    const existed = targets.some(target => existsSync(target.path))

    const removed = []
    for (const target of targets) {
      if (!existsSync(target.path)) continue
      rmSync(target.path, { recursive: true, force: false })
      removed.push({ kind: target.kind, path: target.path })
      fsyncDir(dirname(target.path))
    }

    const residual = targets.filter(target => existsSync(target.path)).map(target => target.path)
    for (const dir of findSessionDirs(join(dshHome, 'sessions'), sessionId)) residual.push(dir)

    const status = residual.length > 0 ? 'PARTIAL' : existed ? 'DELETED' : 'NOT_FOUND'
    return {
      status,
      requestId,
      sessionId,
      sessions: Math.max(plans.length, 1),
      removed,
      residual: { count: residual.length, paths: residual },
    }
  } finally {
    release()
  }
}

export { BridgeError }
