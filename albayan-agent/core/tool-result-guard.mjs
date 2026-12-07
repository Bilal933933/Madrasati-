import { detectPiiTypes } from './redact.mjs'
import { getToolContract, IDENTITY_FIELDS, normalizeKey } from './tool-contracts.mjs'

export function guardToolResult({ tool, result }) {
  if (!getToolContract(tool)) {
    return { decision: 'REJECT', code: 'unknown_tool' }
  }

  const fields = []

  function visit(value, path) {
    if (Array.isArray(value)) {
      value.forEach((item, index) => visit(item, `${path}[${index}]`))
      return
    }
    if (value && typeof value === 'object') {
      for (const [key, child] of Object.entries(value)) {
        const childPath = path ? `${path}.${key}` : key
        if (IDENTITY_FIELDS.has(normalizeKey(key))) {
          fields.push({ path: childPath, kind: 'identity_key' })
        }
        visit(child, childPath)
      }
      return
    }
    if (typeof value === 'string') {
      const types = detectPiiTypes(value, { structuredOnly: true })
      if (types.length > 0) fields.push({ path: path || '$', kind: 'pii_value', types })
    }
  }

  visit(result, '')

  return fields.length > 0
    ? { decision: 'REJECT', code: 'tool_result_identity_leak', fields }
    : { decision: 'ACCEPT' }
}
