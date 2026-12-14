import { readFileSync } from 'node:fs'
import wordList from 'word-list'

// The fixed WASM classifier uses bit positions in this smaller vocabulary.
export const vocabulary = Object.freeze([
  'flight',
  'invoice',
  'meeting',
  'appointment',
  'insurance',
  'booking',
  'payment',
  'order',
  'receipt',
  'delivery',
  'travel',
  'renewal',
  'deadline',
  'contract',
  'report',
  'document',
  'project',
  'reminder',
  'reservation',
  'event',
  'file',
  'message'
])
let dictionary
export function englishWord(value) {
  if (typeof value !== 'string' || !/^[a-z]+$/.test(value)) return false
  if (vocabulary.includes(value)) return true
  dictionary ??= new Set(readFileSync(wordList, 'utf8').split(/\r?\n/))
  return dictionary.has(value)
}
const invalid = () => {
  throw new Error('invalid reader response')
}
const date = (s) =>
  typeof s === 'string' &&
  /^\d{4}-\d\d-\d\d$/.test(s) &&
  Number.isFinite(Date.parse(s)) &&
  new Date(s).toISOString().slice(0, 10) === s

function datetime(s) {
  if (typeof s !== 'string') return false
  const m =
    /^(\d{4}-\d\d-\d\d)T(?:[01]\d|2[0-3]):[0-5]\d:[0-5]\d(?:Z|[+-](?:(?:0\d|1[0-3]):[0-5]\d|14:00))$/.exec(s)
  return !!m && date(m[1])
}

export function validate(q, value) {
  if (q.type === 'hint') return englishWord(value) ? value : invalid()
  const member = (v) => typeof v === 'string' && Array.isArray(q.options) && q.options.includes(v)
  switch (q.type) {
    case 'excerpt':
    case 'summary':
    case 'text':
      break
    case 'noul':
      if (Number.isFinite(value) && value >= 0 && value <= 1) return value
      break
    case 'score':
      if (Array.isArray(q.levels) && Number.isFinite(value) && value >= 0 && value <= q.levels.length - 1)
        return value
      break
    case 'boolean':
      if (typeof value === 'boolean') return value
      break
    case 'choice':
    case 'enum':
      if (member(value)) return value
      break
    case 'multiple':
      if (
        Array.isArray(value) &&
        value.length > 0 &&
        value.length <= q.max &&
        new Set(value).size === value.length &&
        value.every(member)
      )
        return value
      break
    case 'integer':
    case 'decimal':
      if (
        Number.isFinite(value) &&
        value >= q.min &&
        value <= q.max &&
        (q.type === 'decimal' || Number.isSafeInteger(value))
      )
        return value
      break
    case 'date':
      if (date(value)) return value
      break
    case 'datetime':
      if (datetime(value)) return value
      break
    default:
      return invalid()
  }
  if (value === 'Unknown' || value === 'Other') return value
  return invalid()
}

export function interrogate(answer, audit, budget = 4) {
  return (question) => {
    if (budget-- <= 0) throw new Error('question budget exhausted')
    let wire
    try {
      wire = answer(structuredClone(question))
      if (typeof wire !== 'string' || wire.length > 512) invalid()
      const value = JSON.parse(wire)
      // Reject alternative encodings, rounded numbers, trailing data and extra fields.
      if (JSON.stringify(value) !== wire) invalid()
      if (question.allowed && !question.allowed.includes(value)) invalid()
      const checked = validate(question, value)
      audit({ question, valid: true, answer: checked })
      return checked
    } catch {
      audit({ question, valid: false }, typeof wire === 'string' ? wire.slice(0, 512) : '')
      return invalid()
    }
  }
}
