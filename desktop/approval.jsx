import React from 'react'
import { structuredPatch } from 'diff'

export function CallFields({ call }) {
  return (
    <dl className="approvalFields">
      {Object.entries(call)
        .filter(([key]) => !['tool', 'reason'].includes(key))
        .map(([key, value]) => (
          <React.Fragment key={key}>
            <dt>{key === 'title' && call.tool === 'email.send' ? 'Subject' : key}</dt>
            <dd>{typeof value === 'string' ? value || '(empty)' : JSON.stringify(value)}</dd>
          </React.Fragment>
        ))}
    </dl>
  )
}

// Keep large insertions and deletions in a single block each.
function blocks(lines) {
  const groups = []
  for (const line of lines) {
    const kind = line.startsWith('+') ? 'addition' : line.startsWith('-') ? 'removal' : ''
    if (groups.at(-1)?.kind !== kind) groups.push({ kind, lines: [] })
    groups.at(-1).lines.push(line)
  }
  return groups
}

export function FileChanges({ op, applied = false }) {
  if (op.stale) return <p>The file changed. Refresh to review a new version before approving.</p>
  const patch = structuredPatch('', '', op.before, op.after, '', '', { context: 3, timeout: 100 })
  if (!patch)
    return (
      <>
        <h4>{applied ? 'Before' : 'Current file'}</h4>
        <pre>{op.before}</pre>
        <h4>{applied ? 'After' : 'File after approval'}</h4>
        <pre>{op.after}</pre>
      </>
    )
  if (!patch.hunks.length) return <p>No text changes.</p>
  return (
    <pre className="approvalDiff" aria-label={applied ? 'Applied changes' : 'Proposed changes'}>
      {patch.hunks.map((h, i) => (
        <React.Fragment key={i}>
          <span className="range">
            @@ -{h.oldStart},{h.oldLines} +{h.newStart},{h.newLines} @@
          </span>
          {blocks(h.lines).map(({ kind, lines }, j) => (
            <span key={j} className={kind}>
              {lines.join('\n')}
            </span>
          ))}
        </React.Fragment>
      ))}
    </pre>
  )
}
