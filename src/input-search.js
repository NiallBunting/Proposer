import { editableCapture } from './watched-edit.js'
import { fileIdentity } from './jobs.js'
import { fileContext } from './file-input.js'
import { digest } from './policy.js'

// Sparse local term vectors. No external embedding service or second retained corpus.
const ignored = new Set(
  'a an the my me is are was were when what where to of in on for about related find show previous emails inputs'.split(
    ' '
  )
)
const aliases = new Map([
  ['soccer', 'football'],
  ['flights', 'flight'],
  ['bookings', 'booking'],
  ['matches', 'match'],
  ['tickets', 'ticket']
])
function terms(text) {
  const words =
    text
      .normalize('NFKC')
      .toLowerCase()
      .match(/[\p{L}\p{N}]+/gu) ?? []
  return new Set(words.filter((w) => !ignored.has(w)).map((w) => aliases.get(w) ?? w))
}

export function inputAllowed(row, connections, config, project) {
  if (!row) return false
  const meta = JSON.parse(row.metadata)
  if (!meta.connection) return row.topic === 'email.received' && config.email
  const c = connections.find((c) => c.id === meta.connection)
  return (
    c?.enabled &&
    (!project || !c.project || c.project === project) &&
    (c.type !== 'mail' || config.email) &&
    digest(JSON.stringify(c)) === meta.revision
  )
}

// A review retains at most this many searches; the model sees the remainder.
export const searchLimit = 3

// Argument shape only; the retained-search count is checked where results live.
export function searchRequestValid(args) {
  return (
    !!args &&
    Object.keys(args).sort().join() === 'query,reason' &&
    typeof args.query === 'string' &&
    args.query.length <= 180 &&
    !!args.query.trim() &&
    !/[\x00-\x1f]/.test(args.query)
  )
}

export function inputSearch(app, id, models, project) {
  const bus = app.bus
  const binding = digest(JSON.stringify(models))
  // Keep the historical cutoff, except for the caller's own newly committed tool results.
  const select = `WITH caller(id) AS (VALUES (?))
    SELECT e.id,e.topic,e.metadata,q.raw FROM quarantine q JOIN events e ON e.id=q.event
    WHERE (e.id<(SELECT id FROM caller) OR (e.topic='plugin.input' AND e.id IN
      (SELECT json_extract(detail,'$.resultInput') FROM trace WHERE event=(SELECT id FROM caller))))
    AND e.topic IN ('email.received','file.changed','plugin.input','calendar.changed')`
  const past = bus.trace(id).steps.filter((s) => s.inputSearch)
  if (past.some((s) => s.binding !== binding)) throw Error('Search destination changed')
  const results = past.map(({ inputSearch: r }) => ({
    query: r.query,
    matches: r.matches.map(({ id }) => match(id))
  }))
  const ids = () => results.flatMap((r) => r.matches.map((m) => m.id))
  function lookup(inputId, connections = app.files.connections(), config = app.options()) {
    if (!Number.isSafeInteger(inputId) || !ids().includes(inputId)) throw Error('Unknown input match')
    const row = bus.one(select + ' AND e.id=?', id, inputId)
    if (!inputAllowed(row, connections, config, project)) throw Error('Input unavailable')
    return row
  }
  function check() {
    if (!results.length) return
    const connections = app.files.connections(),
      config = app.options()
    for (const inputId of new Set(ids())) lookup(inputId, connections, config)
  }
  function search(args) {
    if (results.length >= searchLimit || !searchRequestValid(args)) throw Error('Invalid input search')
    const query = terms(args.query)
    const ranked = []
    const connections = app.files.connections(),
      config = app.options()
    const reference = args.query.trim().replace(/^file:\s*/i, '')
    const hash = /^[a-f0-9]{64}$/i.test(reference)
    const fileOnly = hash || /^file:/i.test(args.query.trim())
    const seen = new Set()
    const exact = /^(?:input\s*#?\s*|#)([1-9]\d*)$/i.exec(args.query.trim())
    if (exact) {
      const inputId = Number(exact[1])
      const row = Number.isSafeInteger(inputId) && bus.one(select + ' AND e.id=?', id, inputId)
      if (inputAllowed(row, connections, config, project)) ranked.push({ id: inputId })
    } else if (fileOnly || query.size)
      for (const row of bus.db.prepare(select + ' ORDER BY e.id DESC').iterate(id)) {
        if (!inputAllowed(row, connections, config, project)) continue
        const raw = JSON.parse(row.raw)
        if (fileOnly) {
          if (row.topic !== 'file.changed' || !raw.key) continue
          const identity = fileIdentity(bus, JSON.parse(row.metadata).connection, raw.key)
          if (seen.has(identity)) continue
          if (hash ? identity !== reference.toLowerCase() : reference !== raw.body && reference !== raw.path)
            continue
          seen.add(identity)
          ranked.push({ id: row.id })
          if (ranked.length === 10 || hash) break
          continue
        }
        const vector = terms(
          [raw.subject, raw.body, raw.path, raw.content, raw.diff]
            .filter((x) => typeof x === 'string')
            .join(' ')
        )
        let score = 0
        for (const word of query) if (vector.has(word)) score++
        if (!score) continue
        ranked.push({ id: row.id, score })
        ranked.sort((a, b) => b.score - a.score)
        ranked.length = Math.min(10, ranked.length)
      }
    const matches = ranked.map(({ id }) => match(id))
    results.push({ query: args.query, matches })
    bus.log(id, {
      actor: 'host',
      binding,
      inputSearch: { query: args.query, matches: matches.map(({ id }) => ({ id })) },
      reason: args.reason,
      outcome: 'Input search · ' + matches.length + ' matches'
    })
  }
  function match(inputId) {
    const row = bus.one(
      `SELECT i.history,s.round,s.slot FROM shared_summaries s JOIN interviews i ON i.event=s.event
        WHERE s.input=? AND i.binding=? ORDER BY s.event DESC,s.round DESC,s.slot DESC LIMIT 1`,
      inputId,
      binding
    )
    const summary = row && JSON.parse(row.history)[row.round - 1][row.slot].answer
    const result = summary ? { id: inputId, summary } : { id: inputId }
    const file = bus.one(select + " AND e.id=? AND e.topic='file.changed'", id, inputId)
    if (file && inputAllowed(file, app.files.connections(), app.options(), project)) {
      const raw = JSON.parse(file.raw)
      const { key, change } = raw
      const connection = JSON.parse(file.metadata).connection
      if (
        editableCapture(raw) &&
        app.files.connections().find((c) => c.id === connection)?.['files.edit'] !== 'off'
      )
        result.editConnection = connection
      if (key) result.fileHash = fileIdentity(bus, JSON.parse(file.metadata).connection, key)
      if (['added', 'changed', 'removed'].includes(change)) result.change = change
    }
    return result
  }
  function source(inputId) {
    const row = lookup(inputId)
    const raw = JSON.parse(row.raw)
    return {
      text: row.topic === 'file.changed' ? fileContext(raw) : raw.body.slice(0, 8000),
      fields: row.topic === 'email.received' && raw.from ? { sender: raw.from } : {}
    }
  }
  function read(inputId) {
    return source(inputId).text
  }
  return { results, check, search, read, source }
}
