import { createReadStream, existsSync, readdirSync } from 'node:fs'
import { join } from 'node:path'
import { createZstdDecompress } from 'node:zlib'

/**
 * Session-lineage discovery from the durable DSH store.
 *
 * DSH writes one directory per session (`<DSH_HOME>/sessions/<bucket>/<id>/`)
 * and the first JSONL record is the immutable header, which carries
 * `parentSession` for subagent children. Deleting a parent alone would leave
 * every descendant's transcript, spill file, and cache record behind, so the
 * bridge walks the tree before it removes anything.
 */

const HEADER_LIMIT = 1024 * 1024

function firstLineFromStream (stream) {
  return new Promise((resolve, reject) => {
    let text = ''
    const done = (value, error) => {
      stream.destroy()
      if (error) reject(error)
      else resolve(value)
    }
    stream.on('data', chunk => {
      text += chunk.toString('utf8')
      const index = text.indexOf('\n')
      if (index >= 0) done(text.slice(0, index))
      else if (text.length > HEADER_LIMIT) done(null, new Error('session header exceeds 1 MiB'))
    })
    stream.on('error', error => done(null, error))
    stream.on('end', () => done(text.length > 0 ? text.split('\n')[0] : null))
  })
}

function firstLineFromZstd (file) {
  const source = createReadStream(file)
  const unzip = createZstdDecompress()
  source.on('error', error => unzip.destroy(error))
  source.pipe(unzip)
  return firstLineFromStream(unzip)
}

function headerFileOf (dir) {
  const names = readdirSync(dir, { withFileTypes: true })
    .filter(entry => entry.isFile() && /^session\.v\d+\.jsonl(\.zstd)?$/.test(entry.name))
    .map(entry => entry.name)
  const zstd = names.find(name => name.endsWith('.zstd'))
  return zstd !== undefined ? join(dir, zstd) : names[0] === undefined ? null : join(dir, names[0])
}

function parseHeader (line, dir) {
  const value = JSON.parse(line)
  if (value === null || typeof value !== 'object' || value.type !== 'session') {
    throw new Error(`not a session header: ${dir}`)
  }
  if (typeof value.id !== 'string' || value.id === '') throw new Error(`session header without id: ${dir}`)
  return {
    sessionId: value.id,
    sessionDir: dir,
    parentSession: typeof value.parentSession === 'string' ? value.parentSession : null,
    delegationDepth: typeof value.delegationDepth === 'number' ? value.delegationDepth : 0,
  }
}

async function readSession (dir) {
  const file = headerFileOf(dir)
  if (file === null) return null
  const line = file.endsWith('.zstd')
    ? await firstLineFromZstd(file)
    : await firstLineFromStream(createReadStream(file))
  if (line === null || line === '') throw new Error(`empty session header: ${dir}`)
  return parseHeader(line, dir)
}

/** Every readable session header under the store, keyed by id. */
export async function discoverSessions (sessionsRoot) {
  const sessions = new Map()
  const unreadable = []
  if (!existsSync(sessionsRoot)) return { sessions, unreadable }
  const buckets = readdirSync(sessionsRoot, { withFileTypes: true })

  for (const bucket of buckets) {
    if (!bucket.isDirectory() || bucket.isSymbolicLink()) continue
    const bucketPath = join(sessionsRoot, bucket.name)
    for (const entry of readdirSync(bucketPath, { withFileTypes: true })) {
      if (!entry.isDirectory() || entry.isSymbolicLink()) continue
      const dir = join(bucketPath, entry.name)
      try {
        const session = await readSession(dir)
        if (session !== null) sessions.set(session.sessionId, session)
      } catch (error) {
        unreadable.push({ dir, message: error?.message ?? String(error) })
      }
    }
  }

  return { sessions, unreadable }
}

/**
 * The target session plus every descendant, transitively.
 * Throws when any header is unreadable: without a complete parent map the
 * bridge cannot prove that no descendant survives, and a partial delete is
 * worse than a refused one.
 */
export async function lineageOf ({ sessionsRoot, sessionId }) {
  const { sessions, unreadable } = await discoverSessions(sessionsRoot)
  if (unreadable.length > 0) {
    const error = new Error(`lineage is unreadable for ${unreadable.length} session(s)`)
    error.code = 'LINEAGE_UNREADABLE'
    error.unreadable = unreadable
    throw error
  }

  const root = sessions.get(sessionId)
  if (root === undefined) return { found: false, members: [], discovered: sessions.size }

  const children = new Map()
  for (const session of sessions.values()) {
    if (session.parentSession === null) continue
    const list = children.get(session.parentSession) ?? []
    list.push(session)
    children.set(session.parentSession, list)
  }

  const members = []
  const queue = [root]
  const seen = new Set()
  while (queue.length > 0) {
    const current = queue.shift()
    if (seen.has(current.sessionId)) continue
    seen.add(current.sessionId)
    members.push({ sessionId: current.sessionId, sessionDir: current.sessionDir })
    queue.push(...(children.get(current.sessionId) ?? []))
  }

  return { found: true, members, discovered: sessions.size }
}
