// Match only the validated hint, intent and owner-authored source context. A tie is
// intentionally unresolved. No message body or quarantined file name enters here.
const stop = new Set(
  'with from this that mail email inbox project folder file event message work your about name personal calendar'.split(
    ' '
  )
)
const terms = (text) =>
  new Set(
    (text.toLowerCase().match(/[a-z0-9]{3,}/g) || [])
      .map((w) => w.replace(/s$/, ''))
      .filter((w) => !stop.has(w))
  )
export function route(files, source, hint, fallback, kind = '') {
  if (source?.project && files.projects().includes(source.project))
    return { project: source.project, reason: 'Source override' }
  const context = terms(
    [hint, ['request', 'update'].includes(kind) ? '' : kind, source?.name, source?.description]
      .filter(Boolean)
      .join(' ')
  )
  const scores = files
    .projects()
    .filter((id) => id !== 'inbox')
    .map((project) => {
      const title = terms(project),
        body = terms(files.read('PROJECT.md', project))
      const matches = [...context].filter((w) => title.has(w) || body.has(w))
      const score = matches.reduce((n, w) => n + (title.has(w) ? 3 : 1), 0)
      return { project, score, matches }
    })
    .sort((a, b) => b.score - a.score)
  if (scores[0]?.score && scores[0].score !== scores[1]?.score)
    return { ...scores[0], reason: 'Matched project context' }
  return { project: fallback, reason: scores[0]?.score ? 'Tied matches · default' : 'No match · default' }
}
