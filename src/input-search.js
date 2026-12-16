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
  const past = bus.trace(id).steps.filter((s) => s.inputSearch)
  if (past.some((s) => s.binding !== binding)) throw Error('Search destination changed')
  const results = past.map(({ inputSearch: r }) => ({
    query: r.query,
    matches: r.matches.map(({ id }) => match(id))
  }))
  const ids = () => results.flatMap((r) => r.matches.map((m) => m.id))
  const select = `SELECT e.id,e.topic,e.metadata,q.raw FROM quarantine q JOIN events e ON e.id=q.event
    WHERE e.id<? AND e.topic IN ('email.received','file.changed','calendar.changed')`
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
    if (query.size)
      for (const row of bus.db.prepare(select + ' ORDER BY e.id DESC').iterate(id)) {
        if (!inputAllowed(row, connections, config, project)) continue
        const raw = JSON.parse(row.raw)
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
  function match(id) {
    const row = bus.one(
      `SELECT i.history,s.round,s.slot FROM shared_summaries s JOIN interviews i ON i.event=s.event
        WHERE s.input=? AND i.binding=? ORDER BY s.event DESC,s.round DESC,s.slot DESC LIMIT 1`,
      id,
      binding
    )
    const summary = row && JSON.parse(row.history)[row.round - 1][row.slot].answer
    return summary ? { id, summary } : { id }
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
