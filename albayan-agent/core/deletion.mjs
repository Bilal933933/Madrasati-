import { createHash } from 'node:crypto'
import { isAbsolute, join, relative, resolve } from 'node:path'

/**
 * Deletion planning for the product bridge.
 *
 * Pure path arithmetic only: the caller resolves the real session directory
 * (it depends on the session's cwd bucket) and supplies it. Every helper is
 * total and throws on anything that could escape a configured root.
 *
 * The three roots mirror the procedure proven in V-08:
 *   1. `$DSH_HOME/sessions/<bucket>/<sessionId>/`
 *   2. `<spillRoot>/session-<sha256(sessionId)[0:12]>/`
 *   3. `$DSH_HOME/storages/session_projcache/sessions/<sessionId>.json`
 */

export const SESSION_ID_RE = /^[A-Za-z0-9][A-Za-z0-9._-]{0,127}$/

export function assertSessionId (sessionId) {
  if (typeof sessionId !== 'string' || !SESSION_ID_RE.test(sessionId)) {
    throw new Error(`invalid session id: ${JSON.stringify(sessionId)}`)
  }
  if (sessionId.includes('..')) throw new Error(`invalid session id: ${JSON.stringify(sessionId)}`)
  return sessionId
}

export function sessionSpillName (sessionId) {
  assertSessionId(sessionId)
  return `session-${createHash('sha256').update(sessionId).digest('hex').slice(0, 12)}`
}

/** Throw unless `candidate` resolves strictly inside `root`. */
export function assertContained (root, candidate, label = 'path') {
  const rel = relative(resolve(root), resolve(candidate))
  if (rel === '' || rel.startsWith('..') || isAbsolute(rel)) {
    throw new Error(`${label} escapes ${root}: ${candidate}`)
  }
  return candidate
}

export function deletionPlan ({ dshHome, spillRoot, sessionId, sessionDir = null }) {
  if (typeof dshHome !== 'string' || dshHome === '') throw new Error('dshHome is required')
  if (typeof spillRoot !== 'string' || spillRoot === '') throw new Error('spillRoot is required')
  assertSessionId(sessionId)

  const sessionsRoot = join(dshHome, 'sessions')
  const cacheRoot = join(dshHome, 'storages', 'session_projcache', 'sessions')
  const plan = {
    sessionId,
    sessionsRoot,
    sessionDir: sessionDir ?? null,
    spillDir: join(spillRoot, sessionSpillName(sessionId)),
    cacheFile: join(cacheRoot, `${sessionId}.json`),
  }

  assertContained(spillRoot, plan.spillDir, 'spill dir')
  assertContained(cacheRoot, plan.cacheFile, 'projection-cache file')
  if (plan.sessionDir !== null) assertContained(sessionsRoot, plan.sessionDir, 'session dir')
  return plan
}

/** Paths this plan expects to be absent after a complete deletion. */
export function deletionTargets (plan) {
  const targets = [{ kind: 'spill', path: plan.spillDir }, { kind: 'projcache', path: plan.cacheFile }]
  if (plan.sessionDir !== null) targets.unshift({ kind: 'session', path: plan.sessionDir })
  return targets
}
