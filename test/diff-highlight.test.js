import test from 'node:test'
import assert from 'node:assert/strict'
import { capturedGaps, diffHighlights, editDiff } from '../src/diff-highlight.js'
import { fileChange } from '../src/file-input.js'

function marks(diff) {
  return diffHighlights(diff).map(([start, end]) => diff.slice(start, end))
}

test('word highlights retain exact UTF-16 offsets, signs, whitespace and newline markers', () => {
  const prefix = '📦 image: registry/buildserver-'
  for (const excerpt of [true, false]) {
    const { diff } = editDiff(prefix + 'bookworm', prefix + 'trixie', { excerpt })
    assert.deepEqual(marks(diff), ['bookworm', 'trixie'])
    assert.equal(diff.includes('No newline'), !excerpt)
  }
  assert.deepEqual(marks('-one two three four\n+one 2 three 4'), ['two', 'four', '2', '4'])
  assert.deepEqual(marks('-a b\n+a  b'), [' ', '  '])
  assert.deepEqual(marks('-removed\n context\n+added'), [])
  assert.deepEqual(marks('-old\n+new'), [])
  assert.deepEqual(marks('-a old\n-b old\n+a new\n+extra\n+b new'), ['old', 'old', 'new', 'new'])
})

test('each hidden interval is available once, including in saved snapshots', () => {
  const rows = Array.from({ length: 40 }, (_, i) => 'line ' + i)
  const before = rows.join('\n') + '\n'
  const after = before.replace('line 8', 'first change').replace('line 29', 'second change')
  const { gaps, diff } = editDiff(before, after)
  assert.deepEqual(
    gaps.map((gap) => gap.at),
    [0, 9, diff.split('\n').length]
  )
  const expected = [rows.slice(0, 5), rows.slice(12, 26), rows.slice(33)]
  assert.deepEqual(
    gaps.map((gap) => gap.text.split('\n')),
    expected
  )
  const saved = fileChange('modified', { content: before }, { content: after })
  assert.deepEqual(
    capturedGaps(saved.diff, saved.content).map((gap) => gap.text.split('\n')),
    expected
  )
  assert.deepEqual(capturedGaps(saved.diff, undefined), [])
  assert.deepEqual(editDiff('old', 'new', { excerpt: true }).gaps, [])
  assert.deepEqual(editDiff(before, '').gaps, [])
})
