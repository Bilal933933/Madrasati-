import { createHmac } from 'node:crypto'

const ARABIC_NAME_SEEDS = [
  'أحمد', 'محمد', 'محمود', 'مصطفى', 'علي', 'عمر', 'خالد', 'حسن', 'حسين', 'إبراهيم',
  'ابراهيم', 'يوسف', 'كريم', 'سامي', 'سارة', 'فاطمة', 'مريم', 'نور', 'هدى', 'ليلى',
  'ياسمين', 'عبدالله', 'عبدالرحمن', 'رنا', 'ريم', 'دينا', 'أمل', 'هبة', 'منى', 'سلمى',
  'زياد', 'طارق', 'أنس', 'انس', 'ياسين', 'مروان', 'باسم', 'رامي', 'شريف', 'عمرو',
  'صلاح', 'نادر', 'وليد', 'عادل', 'سعيد', 'جمال', 'كمال', 'مجدي', 'هاني', 'أيمن',
  'ايمن', 'خديجة', 'زينب', 'رقية', 'سعاد', 'نادية',
]

const ARABIC_NAME_RE = new RegExp(
  `(?:${ARABIC_NAME_SEEDS.join('|')})\\s+[\\u0600-\\u06FF]{3,}`,
  'g',
)

const ENGLISH_NAME_RE =
  /\b(?!(?:The|Student|Students|Mr|Mrs|Ms|Dr|Teacher)\b)[A-Z][a-z]{2,}\s+[A-Z][a-z]{2,}\b/g

const EMAIL_RE = /[A-Za-z0-9._%+-]+@[A-Za-z0-9.-]+\.[A-Za-z]{2,}/g
const NATIONAL_ID_RE = /(?<!\d)\d{14}(?!\d)/g
const PHONE_RE = /(?<![\w])(?:\+\d{1,3}[\s-]?)?\d{9,13}(?![\w])/g
const ADDRESS_RE =
  /(?:^|(?<=[\s،,.;]))(?:شارع|طريق|ميدان|حيّ|حي|قرية|مدينة|street|st\.?|road|rd\.?|avenue|ave\.?)\s+[^\n]+/gi

const RULES = Object.freeze([
  { type: 'EMAIL', re: EMAIL_RE, structured: true },
  { type: 'NATIONAL_ID', re: NATIONAL_ID_RE, structured: true },
  { type: 'PHONE', re: PHONE_RE, structured: true },
  { type: 'ADDRESS', re: ADDRESS_RE, structured: false },
  { type: 'PERSON', re: ARABIC_NAME_RE, structured: false },
  { type: 'PERSON', re: ENGLISH_NAME_RE, structured: false },
])

export function detectPiiTypes(text, { structuredOnly = false } = {}) {
  if (typeof text !== 'string' || text.length === 0) return []
  const types = []
  for (const rule of RULES) {
    if (structuredOnly && !rule.structured) continue
    rule.re.lastIndex = 0
    const hit = rule.re.test(text)
    rule.re.lastIndex = 0
    if (hit) types.push(rule.type)
  }
  return types
}

export function createRedactor({ sessionSecret } = {}) {
  if (typeof sessionSecret !== 'string' || sessionSecret.length < 16) {
    throw new Error('sessionSecret must be a string of at least 16 characters')
  }

  function tokenFor(type, value) {
    const digest = createHmac('sha256', sessionSecret)
      .update(`${type}\u0000${value}`)
      .digest('hex')
      .slice(0, 8)
    return `[${type}_${digest}]`
  }

  function redact(text) {
    if (typeof text !== 'string') throw new TypeError('text must be a string')
    let out = text
    for (const rule of RULES) {
      rule.re.lastIndex = 0
      out = out.replace(rule.re, match => tokenFor(rule.type, match))
    }
    return out
  }

  return { redact }
}
