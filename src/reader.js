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
export function reader(body) {
  const words = new Set(body.toLowerCase().match(/[a-z]+/g))
  let mask = 0
  vocabulary.slice(0, -1).forEach((word, i) => {
    if (words.has(word)) mask |= 1 << i
  })
  signals.forEach((group, i) => {
    if (group.some((w) => words.has(w))) mask |= 1 << (24 + i)
  })
  if (/\bplease confirm (?:your |the )?flight\b/i.test(body)) mask |= 1 << 28
  const { answer } = new WebAssembly.Instance(rules, {}).exports
  return (question) => {
    const index = questions.indexOf(question.id)
    if (index < 0) throw Error('unknown question')
    const code = answer(index, mask)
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
