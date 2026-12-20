// Repeatable memory evaluation harness for Proposer. Builds an isolated
// temporary workspace, replays a synthetic story through the real application
// (Desktop + Live) and scores the three stages:
//   1. Ingestion  — was the relevant information retained?
//   2. Retrieval  — was the appropriate memory made available to the agent?
//   3. Reasoning  — did the agent interpret and use the retrieved information?
// Stub mode is fully deterministic and offline; real mode talks to a
// configurable OpenAI-compatible endpoint and is opt-in only.
import { mkdtempSync, writeFileSync, readFileSync, rmSync } from 'node:fs'
import { join } from 'node:path'
import { tmpdir } from 'node:os'
import { Desktop } from '../../src/desktop.js'
import { Live } from '../../src/live.js'
import {
  complete as realComplete,
  proposerTurn as realProposerTurn,
  jevBatch as realJevBatch
} from '../../src/connectors.js'
import { STORY } from './scenarios.js'

export { STORY }

// Token counts are estimated from serialised length; no tokenizer dependency.
const estimateTokens = (chars) => Math.ceil(chars / 4)

const unknownAnswer = "I don't have that information."

// The deterministic stub answers strictly from what reached its context: it is
// a wiring probe for retrieval, not a reasoning model. Real mode scores the
// model's own reply against the rubric.
function buildAnswer(state, probe) {
  if (!probe.facts.length) return unknownAnswer
  const sources = [
    ...Object.values(state.markdown ?? {}),
    ...(state.workspaceResults ?? []).map((r) => r.result ?? '')
  ].filter((s) => typeof s === 'string')
  const found = probe.facts.filter((f) => sources.some((s) => s.includes(f.needle)))
  if (!found.length) return unknownAnswer
  let answer = found.map((f) => f.phrase).join('; ')
  if (probe.conflict) answer += '. The observations conflict.'
  return answer
}

function checkRetrieval(state, probe) {
  const markdown = Object.values(state.markdown ?? {}).join('\n')
  const workspace = (state.workspaceResults ?? []).map((r) => r.result ?? '').join('\n')
  const missing = []
  const surfaces = {}
  for (const fact of probe.facts) {
    const inMarkdown = markdown.includes(fact.needle)
    const inWorkspace = workspace.includes(fact.needle)
    surfaces[fact.needle] = inMarkdown ? 'markdown' : inWorkspace ? 'workspace' : 'missing'
    if (!inMarkdown && !inWorkspace) missing.push(fact.needle)
  }
  return { retrieved: !missing.length, missing, surfaces }
}

function scoreRubric(rubric, text) {
  const lower = String(text ?? '').toLowerCase()
  const all = (rubric.all ?? []).every((s) => lower.includes(s))
  const any = !rubric.anyOf?.length || rubric.anyOf.some((s) => lower.includes(s))
  const none = !(rubric.none ?? []).some((s) => lower.includes(s))
  return all && any && none
}

export async function runEvaluation(options = {}) {
  const mode = options.mode ?? 'stub'
  if (!['stub', 'real'].includes(mode)) throw Error('Unknown evaluation mode ' + mode)
  const model = options.model ?? {}
  if (mode === 'real' && (!model.baseUrl || !model.modelId))
    throw Error('Real evaluations need MEMORY_EVAL_BASE_URL and MEMORY_EVAL_MODEL')
  const filter = options.filter

  const base = mkdtempSync(join(tmpdir(), 'memory-eval-'))
  const desk = new Desktop(join(base, 'data', 'workspace'))
  desk.dispatch('settings', { key: 'watcherDelay', value: 0, base: desk.snapshot().config })

  // Per-flow accounting. `flow` names the active scenario for the captures.
  const flow = { id: 'setup' }
  const stats = new Map()
  const stat = () => {
    if (!stats.has(flow.id))
      stats.set(flow.id, { proposer: 0, reader: 0, jev: 0, inspections: 0, promptChars: 0, states: [] })
    return stats.get(flow.id)
  }
  // The stub responder is swapped per flow; real mode passes through.
  const responder = { complete: async () => '[]', proposerTurn: async () => ({}) }
  const setScript = ({ hint = 'travel', proposer }) => {
    responder.complete = async (c, k, system) => (system.includes('dictionary word') ? hint : '[]')
    responder.proposerTurn = async (c, k, system, state) => proposer(state)
  }
  const api = {
    complete: async (c, k, system, prompt) => {
      stat().reader++
      stat().promptChars += prompt.length + system.length
      return mode === 'stub' ? responder.complete(c, k, system) : realComplete(c, k, system, prompt)
    },
    proposerTurn: async (c, k, system, state, tools, usage) => {
      stat().proposer++
      stat().promptChars += JSON.stringify(state).length + system.length
      stat().states.push(state)
      return mode === 'stub'
        ? responder.proposerTurn(c, k, system, state)
        : realProposerTurn(c, k, system, state, tools, usage)
    },
    jevBatch: async (c, k, state, specs) => {
      stat().jev++
      stat().promptChars += JSON.stringify(state).length
      return mode === 'stub' ? {} : realJevBatch(c, k, state, specs)
    },
    deliver: async () => {
      throw Error('The evaluation harness never delivers external outputs')
    }
  }
  const live = new Live(desk.app, join(base, 'data'), null, api)
  const add = (value, password) =>
    live.configure({
      base: live.snapshot().connectionBase,
      value: {
        name: 'Eval',
        description: 'Memory evaluation',
        project: '',
        enabled: true,
        interval: 60,
        ...value
      },
      password
    })

  const results = []
  const eventIds = new Map()
  const notePaths = new Map()
  const duration = { ingestMs: 0, probesMs: 0, totalMs: 0 }
  const started = performance.now()
  const noteFile = (path) => readFileSync(desk.app.files.path(path, '@memory'), 'utf8')

  // Resolves a flow to a settled state: disclosures are declined (the harness
  // never releases held text), memory notes are approved and recorded, and any
  // other pending operation is rejected.
  const settle = async (eventId, key) => {
    for (let i = 0; i < 12; i++) {
      const state = live.b.one('SELECT state FROM events WHERE id=?', eventId)?.state
      if (state === 'disclosure') {
        for (const item of desk.dispatch('trace', { id: eventId }).disclosures ?? [])
          desk.dispatch('disclose', { id: eventId, token: item.token, approve: false })
        await live.evaluate()
        continue
      }
      const notes = desk.app.pending().filter((o) => o.call.tool === 'memory.note')
      const others = desk.app.pending().filter((o) => o.call.tool !== 'memory.note')
      for (const op of notes) {
        const paths = notePaths.get(key) ?? []
        paths.push(op.call.path)
        notePaths.set(key, paths)
        desk.app.review(op.token, true)
      }
      for (const op of others) desk.app.review(op.token, false)
      if (!notes.length && !others.length) {
        if (['done', 'failed', 'no_action_needed'].includes(state)) return
        await live.evaluate()
        continue
      }
    }
  }

  try {
    if (mode === 'real')
      add({ type: 'model', url: model.baseUrl, model: model.modelId, workspace: true }, model.apiKey ?? '')
    else add({ type: 'model', url: 'https://eval.test/v1', model: 'eval-brain' })

    // Owner baseline: seeded MEMORY.md and a supporting project document.
    writeFileSync(desk.app.files.path('MEMORY.md', '@memory'), STORY.seedMemoryFile)
    for (const [project, body] of Object.entries(STORY.seedProjects)) {
      desk.app.files.create(project)
      writeFileSync(desk.app.files.path('PROJECT.md', project), body)
    }

    // Stage 1: ingestion. Deliver each event, let the review propose a memory
    // note, approve it as the owner, then verify retention and provenance.
    for (const event of STORY.events) {
      flow.id = event.id
      const t0 = performance.now()
      setScript({
        hint: event.hint,
        proposer: (state) =>
          state.takenActions?.length
            ? { name: 'no_action_needed', args: { reason: 'Nothing actionable.' } }
            : { name: 'capture_observation', args: { body: event.noteBody, reason: 'Remember this.' } }
      })
      const eventId = desk.app.receive({ id: event.id, from: event.from, body: event.body })
      desk.app.drain()
      eventIds.set(event.id, eventId)
      await live.evaluate()
      await settle(eventId, event.id)
      duration.ingestMs += performance.now() - t0
      const paths = notePaths.get(event.id) ?? []
      let retained = false
      let provenance = false
      if (paths.length) {
        try {
          const body = noteFile(paths[0])
          retained = event.retains.every((fragment) => body.includes(fragment))
          provenance = body.includes('source:')
        } catch {
          retained = false
        }
      }
      results.push({ kind: 'event', id: event.id, stage: 'ingestion', retained, provenance, paths })
    }

    // Stages 2 and 3: retrieval and reasoning probes ride follow-up commands —
    // separate conversations from the ones that ingested the facts.
    for (const probe of STORY.probes) {
      if (filter && filter !== '*' && !probe.id.includes(filter) && !probe.dimension.includes(filter))
        continue
      flow.id = probe.id
      const t0 = performance.now()
      const reads = (probe.reads ?? []).flatMap((key) => notePaths.get(key) ?? [])
      let turn = 0
      setScript({
        hint: 'travel',
        proposer: (state) => {
          turn++
          if (mode === 'stub' && turn === 1 && reads.length)
            return reads.map((path) => ({
              name: 'read',
              args: { project: '@memory', path, reason: 'Check memory.' }
            }))
          return {
            name: 'reply',
            args: { message: buildAnswer(state, probe), reason: 'Answer the question.' }
          }
        }
      })
      const commandId = live.command(eventIds.get(probe.target), probe.question)
      await live.evaluate()
      await settle(commandId, probe.id)
      const entry = stats.get(probe.id)
      const last = entry?.states.at(-1)
      entry.inspections = last?.workspaceResults?.length ?? 0
      const retrieval = last
        ? checkRetrieval(last, probe)
        : { retrieved: !probe.facts.length, missing: probe.facts.map((f) => f.needle), surfaces: {} }
      const reply = live.b.trace(commandId).steps.find((s) => s.actor === 'proposer' && s.reply)?.reply ?? ''
      duration.probesMs += performance.now() - t0
      results.push({
        kind: 'probe',
        id: probe.id,
        dimension: probe.dimension,
        stage: 'retrieval+reasoning',
        targeted: probe.facts.length > 0,
        retrieved: retrieval.retrieved,
        missing: retrieval.missing,
        surfaces: retrieval.surfaces,
        correct: scoreRubric(probe.rubric, reply),
        replyExcerpt: reply.slice(0, 240)
      })
    }
  } finally {
    duration.totalMs = performance.now() - started
    live.stop()
    desk.app.bus.db.close()
    rmSync(base, { recursive: true })
  }

  // Aggregate metrics.
  const ingestResults = results.filter((r) => r.kind === 'event')
  const probeResults = results.filter((r) => r.kind === 'probe')
  const toolCalls = { proposer: 0, reader: 0, jev: 0, inspections: 0, total: 0 }
  let tokensEstimate = 0
  for (const entry of stats.values()) {
    toolCalls.proposer += entry.proposer
    toolCalls.reader += entry.reader
    toolCalls.jev += entry.jev
    toolCalls.inspections += entry.inspections
    tokensEstimate += estimateTokens(entry.promptChars)
  }
  toolCalls.total = toolCalls.proposer + toolCalls.reader + toolCalls.jev + toolCalls.inspections
  const targeted = probeResults.filter((r) => r.targeted)
  return {
    mode,
    startedAt: new Date().toISOString(),
    results,
    metrics: {
      ingest: {
        passed: ingestResults.filter((r) => r.retained && r.provenance).length,
        total: ingestResults.length
      },
      retrieval: {
        passed: targeted.filter((r) => r.retrieved).length,
        total: targeted.length,
        missing: probeResults.flatMap((r) => r.missing ?? [])
      },
      correctness: {
        passed: probeResults.filter((r) => r.correct).length,
        total: probeResults.length
      },
      toolCalls,
      tokensEstimate
    },
    duration
  }
}
