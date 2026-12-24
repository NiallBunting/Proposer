import { test } from 'node:test'
import assert from 'node:assert/strict'
import { execFileSync } from 'node:child_process'
import { mkdtempSync, readFileSync, rmSync } from 'node:fs'
import { tmpdir } from 'node:os'
import { join } from 'node:path'

test('offline assistant scenarios exercise actual tool availability and approved outcomes', (t) => {
  const dir = mkdtempSync(join(tmpdir(), 'assistant-eval-'))
  t.after(() => rmSync(dir, { recursive: true, force: true }))
  const out = join(dir, 'report.json')
  execFileSync(process.execPath, ['scripts/assistant-eval.js', '--prompts', 'prompts', '--out', out])
  const { mode, results } = JSON.parse(readFileSync(out, 'utf8'))
  assert.equal(mode, 'stub')
  assert.equal(results.length, 8)
  assert.ok(results.every((r) => r.passed))
  assert.equal(results.find((r) => r.scenario === 'search').turns, 6)
  assert.equal(results.find((r) => r.scenario === 'multi-step').executed, 2)
})
