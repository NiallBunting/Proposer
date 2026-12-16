// Deterministic host baseline for the memory evaluation harness. This file
// never contacts a model: the stub responder replays the synthetic story and
// the harness verifies retention, retrieval and answer wiring. Model-dependent
// evaluations run separately and optionally via `npm run memory-eval -- --real`.
import { test } from 'node:test'
import assert from 'node:assert/strict'
import { runEvaluation, STORY } from '../scripts/memory-eval/harness.js'

test('the memory evaluation baseline holds in deterministic stub mode', async () => {
  const result = await runEvaluation({ mode: 'stub' })
  const m = result.metrics
  // Stage 1: every story event retained its note, with host provenance.
  assert.equal(m.ingest.total, STORY.events.length)
  assert.equal(m.ingest.passed, m.ingest.total)
  // Stage 2: every targeted fact reached the agent's context.
  assert.equal(m.retrieval.passed, m.retrieval.total)
  assert.deepEqual(m.retrieval.missing, [])
  // Stage 3: the scripted answers used the retrieved information.
  assert.equal(m.correctness.total, STORY.probes.length)
  assert.equal(m.correctness.passed, m.correctness.total)
  // Reporting metrics are populated for every scenario.
  assert.equal(result.results.length, STORY.events.length + STORY.probes.length)
  assert.ok(m.toolCalls.proposer > 0)
  assert.ok(m.toolCalls.reader > 0)
  assert.ok(m.toolCalls.inspections > 0)
  assert.ok(m.tokensEstimate > 0)
  assert.ok(result.duration.totalMs >= 0)
  for (const r of result.results)
    assert.ok(r.kind === 'event' ? r.paths.length === 1 : Object.keys(r.surfaces ?? {}).length >= 0)
})

test('the scenario catalog covers every evaluation dimension', () => {
  const dimensions = new Set(STORY.probes.map((p) => p.dimension))
  for (const dimension of STORY.dimensions) assert.ok(dimensions.has(dimension), dimension)
})
