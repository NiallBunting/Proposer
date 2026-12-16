#!/usr/bin/env node
// Memory evaluation CLI.
//   node scripts/memory-eval.js                 deterministic stub baseline
//   node scripts/memory-eval.js --real          model evaluation (opt-in)
//   --filter <substr>                           narrow probes by id/dimension
//   --out <file.json>                           write the machine-readable report
// Real mode reads MEMORY_EVAL_BASE_URL, MEMORY_EVAL_API_KEY and
// MEMORY_EVAL_MODEL from the environment.
import { writeFileSync } from 'node:fs'
import { runEvaluation } from './memory-eval/harness.js'

const args = process.argv.slice(2)
const has = (flag) => args.includes(flag)
const value = (flag) => {
  const i = args.indexOf(flag)
  return i === -1 ? undefined : args[i + 1]
}

const pad = (text, width) => String(text).padEnd(width)
const mark = (ok) => (ok === null ? '  - ' : ok ? ' ok ' : 'FAIL ')

function render(result) {
  const lines = [`Proposer memory evaluation — ${result.mode} mode`, '']
  lines.push('Ingestion (retained with provenance)')
  for (const r of result.results.filter((x) => x.kind === 'event'))
    lines.push(`  ${mark(r.retained && r.provenance)}${pad(r.id, 20)} ${r.paths.length} note(s)`)
  lines.push('', 'Retrieval and reasoning')
  for (const r of result.results.filter((x) => x.kind === 'probe')) {
    const surface = Object.entries(r.surfaces ?? {})
      .map(([needle, where]) => `${needle}:${where}`)
      .join(' ')
    lines.push(`  ${mark(r.retrieved)}${mark(r.correct)} ${pad(r.id, 14)} ${pad(r.dimension, 34)} ${surface}`)
    if (r.missing?.length) lines.push(`        missing: ${r.missing.join(', ')}`)
  }
  const m = result.metrics
  lines.push(
    '',
    'Summary',
    `  ingest accuracy        ${m.ingest.passed}/${m.ingest.total}`,
    `  retrieval accuracy     ${m.retrieval.passed}/${m.retrieval.total}${m.retrieval.missing.length ? ' (missing: ' + m.retrieval.missing.join(', ') + ')' : ''}`,
    `  answer correctness     ${m.correctness.passed}/${m.correctness.total}`,
    `  tool calls             ${m.toolCalls.total} (proposer ${m.toolCalls.proposer}, reader ${m.toolCalls.reader}, jev ${m.toolCalls.jev}, inspections ${m.toolCalls.inspections})`,
    `  context tokens (est.)  ${m.tokensEstimate} (serialised chars / 4 heuristic)`,
    `  duration               ${Math.round(result.duration.totalMs)} ms (ingest ${Math.round(result.duration.ingestMs)} ms, probes ${Math.round(result.duration.probesMs)} ms)`
  )
  if (result.mode === 'real')
    lines.push('', 'Real-mode results are model-dependent; rubric scoring is lexical.')
  return lines.join('\n')
}

const mode = has('--real') ? 'real' : 'stub'
try {
  const result = await runEvaluation({
    mode,
    model: {
      baseUrl: process.env.MEMORY_EVAL_BASE_URL,
      apiKey: process.env.MEMORY_EVAL_API_KEY,
      modelId: process.env.MEMORY_EVAL_MODEL
    },
    filter: value('--filter')
  })
  console.log(render(result))
  const out = value('--out') ?? process.env.MEMORY_EVAL_OUT
  if (out) writeFileSync(out, JSON.stringify(result, null, 2) + '\n')
  // The deterministic baseline gates regressions; real mode only reports.
  const m = result.metrics
  if (
    mode === 'stub' &&
    (m.ingest.passed !== m.ingest.total ||
      m.retrieval.passed !== m.retrieval.total ||
      m.correctness.passed !== m.correctness.total)
  )
    process.exitCode = 1
} catch (error) {
  console.error(error.message)
  process.exitCode = 1
}
