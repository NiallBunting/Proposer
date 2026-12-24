import { createHmac, randomBytes } from 'node:crypto'

// Keep intermediate text in this run only. A reference authenticates a slot,
// never the reader's value. Equal values must not provide a guessing oracle.
export function privateResults() {
  const key = randomBytes(32)
  const slots = new Map()
  return {
    hold(input, text) {
      const ref = createHmac('sha256', key)
        .update(JSON.stringify([input, slots.size]))
        .digest('hex')
      slots.set(ref, { input, text })
      return ref
    },
    resolve(input, ref) {
      if (ref === undefined) return
      const slot = slots.get(ref)
      if (!slot || slot.input !== input) throw Error('Invalid private reference')
      return slot.text
    }
  }
}

const valid = (text, limit) =>
  typeof text === 'string' &&
  text.trim() &&
  text.isWellFormed() &&
  text.length <= limit &&
  !text.includes('\0')

// No destination, address, filename or callable operation comes from the reader.
export function readerResult(to, wire) {
  if (typeof wire !== 'string' || wire.length > 16000) throw Error('Invalid reader result')
  const value = JSON.parse(wire)
  const keys = Object.keys(value).sort().join()
  if (to === 'private' && keys === 'text' && valid(value.text, 8000)) return value.text
  if (
    to === 'email_draft' &&
    keys === 'body,subject' &&
    valid(value.subject, 200) &&
    !/[\x00-\x1f\x7f\u2028\u2029]/.test(value.subject) &&
    valid(value.body, 12000)
  )
    return value
  throw Error('Invalid reader result')
}
