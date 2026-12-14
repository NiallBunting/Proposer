import { readFileSync } from 'node:fs'
import { vocabulary } from './guard.js'

const rules = new WebAssembly.Module(readFileSync(new URL('./reader.wasm', import.meta.url)))
const questions = ['topic', 'related', 'kind', 'select']
const signals = [
  ['confirmed', 'confirmation', 'accepted'],
  ['cancelled', 'canceled', 'cancellation'],
  ['please', 'request', 'required', 'action', 'due', 'respond'],
  ['newsletter', 'promotion', 'marketing']
]
// Bit 23 marks memory-worthy wording for the memorable question.
const memoryWords = ['fact', 'remember', 'memorize', 'record']
export const signalLabels = Object.freeze(['confirmation', 'cancellation', 'request', 'advertising'])

function mask(body) {
  const words = new Set(body.toLowerCase().match(/[a-z]+/g))
  let m = 0
  vocabulary.slice(0, -1).forEach((word, i) => {
    if (words.has(word)) m |= 1 << i
  })
  signals.forEach((group, i) => {
    if (group.some((w) => words.has(w))) m |= 1 << (24 + i)
  })
  if (/\bplease confirm (?:your |the )?flight\b/i.test(body)) m |= 1 << 28
  if (memoryWords.some((w) => words.has(w))) m |= 1 << 23
  return m
}

// The flags the fixed reader saw, for the owner's trace view only.
export function describe(body) {
  const m = mask(body)
  return {
    words: vocabulary.slice(0, -1).filter((word, i) => m & (1 << i)),
    groups: signalLabels.filter((label, i) => m & (1 << (24 + i))),
    flight: Boolean(m & (1 << 28))
  }
}

export function reader(body) {
  const m = mask(body)
  const { answer } = new WebAssembly.Instance(rules, {}).exports
  return (question) => {
    if (question.id === 'memorable') return JSON.stringify(Boolean(m & (1 << 23)))
    const index = questions.indexOf(question.id)
    if (index < 0) throw Error('unknown question')
    const code = answer(index, m)
    const value = [
      vocabulary[code] ?? 'message',
      Boolean(code),
      [
        'update',
        'confirmation',
        'cancellation',
        'Unknown',
        'request',
        'confirmation',
        'cancellation',
        'Unknown',
        'confirm booking'
      ][code],
      code ? 'review' : 'skip'
    ][index]
    return JSON.stringify(value)
  }
}
