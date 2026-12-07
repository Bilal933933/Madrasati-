import { createHash } from 'node:crypto'

function normalize(value) {
  if (Array.isArray(value)) return value.map(normalize)
  if (value && typeof value === 'object') {
    const out = {}
    for (const key of Object.keys(value).sort()) {
      if (value[key] === undefined) continue
      out[key] = normalize(value[key])
    }
    return out
  }
  if (typeof value === 'number' && !Number.isFinite(value)) {
    throw new TypeError('args contain a non-finite number')
  }
  return value
}

export function canonicalJson(value) {
  return JSON.stringify(normalize(value))
}

export function argsHash(args) {
  return createHash('sha256').update(canonicalJson(args)).digest('hex')
}
