import { createHmac, timingSafeEqual } from 'node:crypto'

/**
 * Request signing for the NestJS → bridge hop (DESIGN §3).
 *
 * Signed material is length-safe: the body is hashed first, so a newline or
 * JSON punctuation in it cannot shift fields across the delimiter.
 */

export function canonicalRequest ({ method, path, timestamp, nonce, body }) {
  const bodyHash = createHmac('sha256', 'body').update(body).digest('hex')
  return [method.toUpperCase(), path, String(timestamp), nonce, bodyHash].join('\n')
}

export function signRequest (secret, parts) {
  if (typeof secret !== 'string' || secret === '') throw new Error('secret is required')
  return createHmac('sha256', secret).update(canonicalRequest(parts)).digest('hex')
}

const DEFAULT_MAX_SKEW_MS = 60_000

export function verifyRequest (secret, parts, signature, { now = Date.now(), maxSkewMs = DEFAULT_MAX_SKEW_MS } = {}) {
  if (typeof signature !== 'string' || signature.length !== 64) return false
  const timestamp = Number(parts.timestamp)
  if (!Number.isSafeInteger(timestamp)) return false
  if (Math.abs(now - timestamp) > maxSkewMs) return false

  const expected = signRequest(secret, parts)
  const left = Buffer.from(expected, 'hex')
  const right = Buffer.from(signature, 'hex')
  return left.length === right.length && timingSafeEqual(left, right)
}
