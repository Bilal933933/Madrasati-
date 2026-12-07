export const TOOL_TIMEOUT_MS = 20000

export const IDENTITY_FIELDS = Object.freeze(new Set([
  'studentid', 'studentname', 'student', 'sessionid', 'agentid', 'appsessionid',
  'userid', 'ownerid', 'name', 'email', 'phone', 'mobile', 'nationalid',
  'address', 'birthdate', 'parentphone',
]))

export const OPERATION_KEY_FIELDS = Object.freeze(new Set([
  'opkey', 'operationid', 'idempotencykey', 'idempotencytoken',
]))

export function normalizeKey(key) {
  return String(key).replace(/[_-]/g, '').toLowerCase()
}

const string = () => ({ type: 'string' })
const number = () => ({ type: 'number' })
const boolean = () => ({ type: 'boolean' })
const array = () => ({ type: 'array' })

export const TOOL_CONTRACTS = Object.freeze([
  {
    name: 'get_lesson_content',
    timeoutMs: TOOL_TIMEOUT_MS,
    inputSchema: {
      type: 'object',
      additionalProperties: false,
      properties: { lessonId: string() },
      required: ['lessonId'],
    },
    outputSchema: {
      type: 'object',
      additionalProperties: false,
      properties: {
        lessonId: string(),
        title: string(),
        blocks: array(),
        citations: array(),
      },
      required: ['lessonId', 'title', 'blocks', 'citations'],
    },
  },
  {
    name: 'get_student_progress',
    timeoutMs: TOOL_TIMEOUT_MS,
    inputSchema: {
      type: 'object',
      additionalProperties: false,
      properties: { subjectId: string() },
      required: ['subjectId'],
    },
    outputSchema: {
      type: 'object',
      additionalProperties: false,
      properties: {
        subjectId: string(),
        completedLessons: number(),
        totalLessons: number(),
        averageScore: number(),
      },
      required: ['subjectId', 'completedLessons', 'totalLessons', 'averageScore'],
    },
  },
  {
    name: 'get_weak_topics',
    timeoutMs: TOOL_TIMEOUT_MS,
    inputSchema: {
      type: 'object',
      additionalProperties: false,
      properties: { subjectId: string(), limit: number() },
      required: ['subjectId'],
    },
    outputSchema: {
      type: 'object',
      additionalProperties: false,
      properties: { topics: array() },
      required: ['topics'],
    },
  },
  {
    name: 'save_lesson_progress',
    timeoutMs: TOOL_TIMEOUT_MS,
    inputSchema: {
      type: 'object',
      additionalProperties: false,
      properties: {
        lessonId: string(),
        status: { type: 'string', enum: ['started', 'completed'] },
        score: number(),
      },
      required: ['lessonId', 'status'],
    },
    outputSchema: {
      type: 'object',
      additionalProperties: false,
      properties: { lessonId: string(), saved: boolean() },
      required: ['lessonId', 'saved'],
    },
  },
  {
    name: 'submit_assessment',
    timeoutMs: TOOL_TIMEOUT_MS,
    inputSchema: {
      type: 'object',
      additionalProperties: false,
      properties: { assessmentId: string(), answers: array() },
      required: ['assessmentId', 'answers'],
    },
    outputSchema: {
      type: 'object',
      additionalProperties: false,
      properties: { assessmentId: string(), accepted: boolean() },
      required: ['assessmentId', 'accepted'],
    },
  },
])

export function getToolContract(name) {
  return TOOL_CONTRACTS.find(tool => tool.name === name)
}

export function collectSchemaKeys(schema, keys = []) {
  if (!schema || typeof schema !== 'object') return keys
  if (schema.properties) {
    for (const [key, value] of Object.entries(schema.properties)) {
      keys.push(key)
      collectSchemaKeys(value, keys)
    }
  }
  if (schema.items) collectSchemaKeys(schema.items, keys)
  return keys
}

function reject(code, field) {
  return field === undefined ? { decision: 'REJECT', code } : { decision: 'REJECT', code, field }
}

export function validateToolArgs(name, args) {
  const tool = getToolContract(name)
  if (!tool) return reject('unknown_tool')

  if (args === null || typeof args !== 'object' || Array.isArray(args)) {
    return reject('schema_type')
  }

  for (const key of Object.keys(args)) {
    const normalized = normalizeKey(key)
    if (OPERATION_KEY_FIELDS.has(normalized)) return reject('op_key_not_allowed', key)
    if (IDENTITY_FIELDS.has(normalized)) return reject('identity_field_not_allowed', key)
  }

  const { properties, required = [] } = tool.inputSchema

  for (const key of Object.keys(args)) {
    if (!(key in properties)) return reject('schema_additional_property', key)
  }

  for (const key of required) {
    if (!(key in args)) return reject('schema_required_missing', key)
  }

  for (const [key, property] of Object.entries(properties)) {
    if (!(key in args)) continue
    const value = args[key]
    if (property.type === 'string' && typeof value !== 'string') return reject('schema_type', key)
    if (property.type === 'number' && (typeof value !== 'number' || !Number.isFinite(value))) {
      return reject('schema_type', key)
    }
    if (property.type === 'boolean' && typeof value !== 'boolean') return reject('schema_type', key)
    if (property.type === 'array' && !Array.isArray(value)) return reject('schema_type', key)
    if (property.enum && !property.enum.includes(value)) return reject('schema_enum', key)
  }

  return { decision: 'ACCEPT' }
}

export function auditToolContracts(contracts = TOOL_CONTRACTS) {
  const findings = []

  if (contracts.length !== 5) {
    findings.push({ code: 'tool_count', expected: 5, actual: contracts.length })
  }

  for (const tool of contracts) {
    if (tool.timeoutMs !== TOOL_TIMEOUT_MS) {
      findings.push({ code: 'timeout', tool: tool.name, value: tool.timeoutMs })
    }
    if (tool.inputSchema?.additionalProperties !== false) {
      findings.push({ code: 'input_additional_properties', tool: tool.name })
    }
    if (tool.outputSchema?.additionalProperties !== false) {
      findings.push({ code: 'output_additional_properties', tool: tool.name })
    }

    for (const [where, schema] of [['input', tool.inputSchema], ['output', tool.outputSchema]]) {
      for (const key of collectSchemaKeys(schema)) {
        const normalized = normalizeKey(key)
        if (IDENTITY_FIELDS.has(normalized)) {
          findings.push({ code: 'identity_field', tool: tool.name, where, key })
        }
        if (OPERATION_KEY_FIELDS.has(normalized)) {
          findings.push({ code: 'op_key_field', tool: tool.name, where, key })
        }
      }
    }
  }

  return { decision: findings.length ? 'FAIL' : 'PASS', findings }
}
