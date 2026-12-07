import test from 'node:test'
import assert from 'node:assert/strict'
import { spawn } from 'node:child_process'
import { existsSync, mkdirSync, mkdtempSync, rmSync, writeFileSync } from 'node:fs'
import { tmpdir } from 'node:os'
import { join } from 'node:path'
import {
  assertContained, assertSessionId, deletionPlan, deletionTargets, sessionSpillName,
} from '../core/deletion.mjs'
import { signRequest, verifyRequest } from '../core/hmac.mjs'
import { lineageOf } from '../src/bridge/lineage.mjs'
import { deleteSession } from '../src/bridge/delete-session.mjs'
import { writeArtifact } from './helpers/artifact.mjs'

function writeHeader (dir, id, parent = undefined) {
  mkdirSync(dir, { recursive: true })
  const header = {
    type: 'session',
    version: 4,
    id,
    createdAt: Date.now(),
    cwd: '/tmp/cwd',
    isSeeded: false,
    delegationDepth: parent === undefined ? 0 : 1,
    ...(parent === undefined ? {} : { parentSession: parent }),
  }
  writeFileSync(join(dir, 'session.v4.jsonl'), `${JSON.stringify(header)}\n`)
}

function tree () {
  const root = mkdtempSync(join(tmpdir(), 'albayan-u14-'))
  return {
    root,
    dshHome: join(root, 'home'),
    spillRoot: join(root, 'spill'),
    stateDir: join(root, 'state'),
    sessions: join(root, 'home', 'sessions', '--tmp-cwd--'),
  }
}

test('U-14 — deletion plan, lineage closure, idempotency, and busy refusal', async () => {
  assert.equal(assertSessionId('thread-12'), 'thread-12')
  assert.equal(assertSessionId('del-a'), 'del-a')
  for (const bad of ['', '../x', 'a/b', 'a b', '.hidden', 'a'.repeat(200), null]) {
    assert.throws(() => assertSessionId(bad), /invalid session id/)
  }

  // Known vector from the V-08 run: sha256("del-a")[0:12].
  assert.equal(sessionSpillName('del-a'), 'session-d98f0ac67973')

  const t = tree()
  const plan = deletionPlan({ dshHome: t.dshHome, spillRoot: t.spillRoot, sessionId: 'thread-1' })
  assert.equal(plan.spillDir, join(t.spillRoot, 'session-4b0a5fefc328'))
  assert.equal(plan.cacheFile, join(t.dshHome, 'storages', 'session_projcache', 'sessions', 'thread-1.json'))
  assert.equal(plan.sessionDir, null)
  assert.equal(deletionTargets(plan).length, 2)
  assert.throws(() => assertContained(t.spillRoot, join(t.spillRoot, '..', 'escape')), /escapes/)
  assert.throws(() => deletionPlan({ dshHome: t.dshHome, spillRoot: t.spillRoot, sessionId: 'x/y' }), /invalid session id/)

  // Fixture: parent + subagent child + untouched sibling, each with spill and cache.
  writeHeader(join(t.sessions, 'thread-1'), 'thread-1')
  writeHeader(join(t.sessions, 'thread-2'), 'thread-2', 'thread-1')
  writeHeader(join(t.sessions, 'thread-9'), 'thread-9')
  mkdirSync(join(t.spillRoot, 'session-4b0a5fefc328'), { recursive: true })
  writeFileSync(join(t.spillRoot, 'session-4b0a5fefc328', 'result.txt'), 'parent')
  mkdirSync(join(t.spillRoot, 'session-66c6514d811f'), { recursive: true })
  writeFileSync(join(t.spillRoot, 'session-66c6514d811f', 'result.txt'), 'child')
  mkdirSync(join(t.spillRoot, sessionSpillName('thread-9')), { recursive: true })
  const cacheDir = join(t.dshHome, 'storages', 'session_projcache', 'sessions')
  mkdirSync(cacheDir, { recursive: true })
  for (const id of ['thread-1', 'thread-2', 'thread-9']) writeFileSync(join(cacheDir, `${id}.json`), '{}')
  writeFileSync(join(t.sessions, 'thread-1', 'session.lock'), '')

  const lineage = await lineageOf({ sessionsRoot: join(t.dshHome, 'sessions'), sessionId: 'thread-1' })
  assert.equal(lineage.found, true)
  assert.deepEqual(lineage.members.map(member => member.sessionId).sort(), ['thread-1', 'thread-2'])

  const first = await deleteSession({
    dshHome: t.dshHome,
    spillRoot: t.spillRoot,
    stateDir: t.stateDir,
    sessionId: 'thread-1',
    requestId: 'req-1',
    lineage,
  })
  assert.equal(first.status, 'DELETED')
  assert.equal(first.residual.count, 0)
  assert.equal(first.sessions, 2)
  // Every member of the lineage loses all three artifacts, not just the parent.
  for (const id of ['thread-1', 'thread-2']) {
    assert.equal(existsSync(join(t.spillRoot, sessionSpillName(id))), false, `spill of ${id}`)
    assert.equal(existsSync(join(cacheDir, `${id}.json`)), false, `cache of ${id}`)
    assert.equal(existsSync(join(t.sessions, id)), false, `session dir of ${id}`)
  }
  assert.equal(existsSync(join(t.spillRoot, sessionSpillName('thread-9'))), true, 'control spill survives')
  assert.equal(existsSync(join(cacheDir, 'thread-9.json')), true, 'control cache survives')

  const again = await deleteSession({
    dshHome: t.dshHome,
    spillRoot: t.spillRoot,
    stateDir: t.stateDir,
    sessionId: 'thread-1',
    requestId: 'req-2',
  })
  assert.equal(again.status, 'NOT_FOUND')
  assert.equal(again.residual.count, 0)

  const sibling = await lineageOf({ sessionsRoot: join(t.dshHome, 'sessions'), sessionId: 'thread-9' })
  assert.equal(sibling.found, true, 'control session must survive')

  // A live flock holder must produce SESSION_BUSY and touch nothing.
  writeHeader(join(t.sessions, 'thread-3'), 'thread-3')
  writeFileSync(join(t.sessions, 'thread-3', 'session.lock'), '')
  const holder = spawn('flock', [join(t.sessions, 'thread-3', 'session.lock'), 'sleep', '5'], { stdio: 'ignore' })
  await new Promise(resolve => setTimeout(resolve, 300))
  let busy
  try {
    await deleteSession({
      dshHome: t.dshHome,
      spillRoot: t.spillRoot,
      stateDir: t.stateDir,
      sessionId: 'thread-3',
      requestId: 'req-3',
    })
    busy = 'NOT_BUSY'
  } catch (error) {
    busy = error.code
  } finally {
    holder.kill('SIGKILL')
  }
  assert.equal(busy, 'SESSION_BUSY')

  // HMAC: valid round trip, tampered body rejected, stale timestamp rejected.
  const parts = { method: 'POST', path: '/v1/sessions/thread-1/delete', timestamp: 1_700_000_000_000, nonce: 'n-1', body: '{"studentId":7,"requestId":"r"}' }
  const signature = signRequest('secret', parts)
  assert.equal(verifyRequest('secret', parts, signature, { now: parts.timestamp }), true)
  assert.equal(verifyRequest('secret', { ...parts, body: parts.body + ' ' }, signature, { now: parts.timestamp }), false)
  assert.equal(verifyRequest('secret', parts, signature, { now: parts.timestamp + 61_000 }), false)
  assert.equal(verifyRequest('other', parts, signature, { now: parts.timestamp }), false)

  writeArtifact('U-14', 'deletion.json', {
    schema: 'U-14/deletion@1',
    knownSpillVector: sessionSpillName('del-a'),
    lineage: lineage.members.map(member => member.sessionId),
    first: { status: first.status, residual: first.residual.count, sessions: first.sessions },
    retry: { status: again.status },
    siblingSurvives: sibling.found,
    busy,
  })

  rmSync(t.root, { recursive: true, force: true })
})
