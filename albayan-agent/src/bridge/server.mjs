import { closeSync, fsyncSync, mkdirSync, chmodSync, openSync, writeSync, rmSync } from 'node:fs'
import { createServer } from 'node:http'
import { dirname, join } from 'node:path'
import { pathToFileURL } from 'node:url'
import { verifyRequest } from '../../core/hmac.mjs'
import { assertSessionId } from '../../core/deletion.mjs'
import { BridgeError, deleteSession } from './delete-session.mjs'

/**
 * The bridge process: the only component that touches the DSH store.
 *
 * Transport is a Unix domain socket (0600) — no TCP port, no listener reachable
 * from another user. Every mutating request is HMAC-signed by NestJS over
 * method + path + timestamp + nonce + body hash, with a ±60s window and a
 * per-process nonce cache.
 *
 * NestJS decides *whether* a session may be deleted; this process only knows
 * the roots it was started with and refuses anything that is not a valid
 * `thread-<id>` (or a descendant id discovered from the durable headers).
 */

const MAX_BODY = 64 * 1024
const NONCE_TTL_MS = 5 * 60_000
const NONCE_LIMIT = 10_000

function appendAudit (stateDir, row) {
  const file = join(stateDir, 'security.jsonl')
  mkdirSync(dirname(file), { recursive: true, mode: 0o700 })
  const fd = openSync(file, 'a', 0o600)
  try {
    writeSync(fd, JSON.stringify(row) + '\n')
    fsyncSync(fd)
  } finally {
    closeSync(fd)
  }
}

function readBody (req) {
  return new Promise((resolve, reject) => {
    const chunks = []
    let size = 0
    req.on('data', chunk => {
      size += chunk.length
      if (size > MAX_BODY) {
        reject(new BridgeError('BODY_TOO_LARGE', 413, 'request body exceeds 64 KiB'))
        req.destroy()
        return
      }
      chunks.push(chunk)
    })
    req.on('end', () => resolve(Buffer.concat(chunks)))
    req.on('error', reject)
  })
}

function send (res, status, value) {
  const body = JSON.stringify(value)
  res.writeHead(status, { 'content-type': 'application/json', 'content-length': Buffer.byteLength(body) })
  res.end(body)
}

export function createBridge ({
  dshHome,
  spillRoot,
  stateDir,
  secret,
  socketPath = undefined,
  host = undefined,
  port = undefined,
  now = () => Date.now(),
}) {
  if (typeof dshHome !== 'string' || dshHome === '') throw new Error('dshHome is required')
  if (typeof spillRoot !== 'string' || spillRoot === '') throw new Error('spillRoot is required')
  if (typeof stateDir !== 'string' || stateDir === '') throw new Error('stateDir is required')
  if (typeof secret !== 'string' || secret === '') throw new Error('secret is required')
  if (socketPath === undefined && port === undefined) throw new Error('socketPath or port is required')

  mkdirSync(stateDir, { recursive: true, mode: 0o700 })
  const nonces = new Map()

  function acceptNonce (nonce) {
    const at = now()
    for (const [key, expiry] of nonces) {
      if (expiry <= at) nonces.delete(key)
    }
    if (nonces.has(nonce)) return false
    if (nonces.size >= NONCE_LIMIT) return false
    nonces.set(nonce, at + NONCE_TTL_MS)
    return true
  }

  async function handle (req, res) {
    const url = new URL(req.url ?? '/', 'http://bridge')

    if (req.method === 'GET' && url.pathname === '/v1/health') {
      send(res, 200, { ok: true })
      return
    }

    const match = /^\/v1\/sessions\/([^/]+)\/delete$/.exec(url.pathname)
    if (match === null) {
      send(res, 404, { error: 'not_found' })
      return
    }
    if (req.method !== 'POST') {
      send(res, 405, { error: 'method_not_allowed' })
      return
    }

    const raw = await readBody(req)
    const body = raw.toString('utf8')
    const timestamp = req.headers['x-albayan-timestamp']
    const nonce = req.headers['x-albayan-nonce']
    const signature = req.headers['x-albayan-signature']

    const valid = verifyRequest(
      secret,
      { method: 'POST', path: url.pathname, timestamp: Array.isArray(timestamp) ? timestamp[0] : timestamp, nonce: Array.isArray(nonce) ? nonce[0] : nonce, body },
      Array.isArray(signature) ? signature[0] : signature,
      { now: now() },
    )
    if (!valid) {
      send(res, 401, { error: 'invalid_signature' })
      return
    }
    if (!acceptNonce(Array.isArray(nonce) ? nonce[0] : String(nonce))) {
      send(res, 409, { error: 'duplicate_nonce' })
      return
    }

    let payload
    try {
      payload = JSON.parse(body)
    } catch {
      send(res, 400, { error: 'invalid_json' })
      return
    }

    const studentId = payload?.studentId
    const requestId = payload?.requestId
    if (!Number.isSafeInteger(studentId) || studentId <= 0 || typeof requestId !== 'string' || requestId === '') {
      send(res, 400, { error: 'invalid_payload' })
      return
    }

    let sessionId
    try {
      sessionId = assertSessionId(decodeURIComponent(match[1]))
    } catch {
      send(res, 400, { error: 'invalid_session_id' })
      return
    }

    const at = new Date(now()).toISOString()
    try {
      const receipt = await deleteSession({ dshHome, spillRoot, stateDir, sessionId, requestId })
      appendAudit(stateDir, {
        event: 'session_deleted',
        at,
        requestId,
        sessionId,
        studentId,
        status: receipt.status,
        executed: receipt.removed.length > 0,
        sessions: receipt.sessions,
        removed: receipt.removed.map(item => item.kind),
        residual: receipt.residual.count,
      })
      send(res, 200, receipt)
    } catch (error) {
      const status = error instanceof BridgeError ? error.status : 500
      appendAudit(stateDir, {
        event: 'session_delete_failed',
        at,
        requestId,
        sessionId,
        studentId,
        code: error?.code ?? 'INTERNAL',
        message: error?.message ?? String(error),
      })
      send(res, status, {
        error: error?.code ?? 'INTERNAL',
        message: error?.message ?? String(error),
        details: error?.details ?? null,
      })
    }
  }

  const handler = (req, res) => {
    handle(req, res).catch(error => {
      if (!res.headersSent) send(res, 500, { error: 'INTERNAL', message: error?.message ?? String(error) })
      else res.end()
    })
  }

  const server = createServer(handler)
  let listening = false

  return {
    async listen () {
      if (socketPath !== undefined) {
        mkdirSync(dirname(socketPath), { recursive: true, mode: 0o700 })
        try { chmodSync(dirname(socketPath), 0o700) } catch { /* existing dir */ }
        rmSync(socketPath, { force: true })
        await new Promise((resolve, reject) => {
          server.once('error', reject)
          server.listen(socketPath, () => { server.off('error', reject); resolve() })
        })
        chmodSync(socketPath, 0o600)
      } else {
        await new Promise((resolve, reject) => {
          server.once('error', reject)
          server.listen(port, host ?? '127.0.0.1', () => { server.off('error', reject); resolve() })
        })
      }
      listening = true
      return this
    },
    address () { return server.address() },
    async close () {
      if (!listening) return
      await new Promise(resolve => server.close(resolve))
      listening = false
      if (socketPath !== undefined) rmSync(socketPath, { force: true })
    },
  }
}

async function main () {
  const socketPath = process.env.ALBAYAN_BRIDGE_SOCKET
  const bridge = createBridge({
    dshHome: process.env.ALBAYAN_DSH_HOME,
    spillRoot: process.env.ALBAYAN_SPILL_ROOT,
    stateDir: process.env.ALBAYAN_STATE_DIR,
    secret: process.env.ALBAYAN_BRIDGE_SECRET,
    socketPath,
    port: socketPath === undefined ? Number(process.env.ALBAYAN_BRIDGE_PORT ?? 18095) : undefined,
  })
  await bridge.listen()
  const stop = () => { bridge.close().finally(() => process.exit(0)) }
  process.on('SIGTERM', stop)
  process.on('SIGINT', stop)
  process.stdout.write(JSON.stringify({ type: 'ready', socketPath: socketPath ?? null }) + '\n')
}

if (process.argv[1] !== undefined && import.meta.url === pathToFileURL(process.argv[1]).href) {
  await main()
}
