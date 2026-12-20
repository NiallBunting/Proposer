import React from 'react'
import { structuredPatch } from 'diff'

export function isTextEdit(call) {
  return (
    ['edit', 'workspace.edit', 'files.edit'].includes(call?.tool) &&
    typeof call.before === 'string' &&
    typeof call.after === 'string'
  )
}

export function CallFields({ call }) {
  if (isTextEdit(call))
    return (
      <>
        <FileChanges op={call} excerpt />
        <details>
          <summary>Exact arguments</summary>
          <Arguments call={call} />
        </details>
      </>
    )
  return <Arguments call={call} />
}

function Arguments({ call }) {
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
function blocks(lines, excerpt, newlineChanged) {
  const groups = []
  for (let line of lines) {
    // An exact match can end mid-line, anywhere in the file.
    if (excerpt && line.startsWith('\\')) {
      if (!newlineChanged) continue
      line = 'No trailing newline in excerpt'
    }
    const kind = line.startsWith('+') ? 'addition' : line.startsWith('-') ? 'removal' : ''
    if (groups.at(-1)?.kind !== kind) groups.push({ kind, lines: [] })
    groups.at(-1).lines.push(line)
  }
  return groups
}

export function FileChanges({ op, applied = false, excerpt = false }) {
  if (!excerpt && op.stale) return <p>The file changed. Refresh to review a new version before approving.</p>
  const patch = structuredPatch('', '', op.before, op.after, '', '', { context: 3, timeout: 100 })
  if (!patch)
    return (
      <>
        <h4>{excerpt ? 'Matched text' : applied ? 'Before' : 'Current file'}</h4>
        <pre>{op.before}</pre>
        <h4>{excerpt ? 'Replacement' : applied ? 'After' : 'File after approval'}</h4>
        <pre>{op.after}</pre>
      </>
    )
  if (!patch.hunks.length) return <p>No text changes.</p>
  return (
    <pre
      className="approvalDiff"
      aria-label={excerpt ? 'Requested edit' : applied ? 'Applied changes' : 'Proposed changes'}
    >
      {patch.hunks.map((h, i) => (
        <React.Fragment key={i}>
          <span className="range">
            {excerpt
              ? 'Requested edit · matched text → replacement'
              : `@@ -${h.oldStart},${h.oldLines} +${h.newStart},${h.newLines} @@`}
          </span>
          {blocks(h.lines, excerpt, op.before.endsWith('\n') !== op.after.endsWith('\n')).map(
            ({ kind, lines }, j) => (
              <span key={j} className={kind}>
                {lines.join('\n')}
              </span>
            )
          )}
        </React.Fragment>
      ))}
    </pre>
  )
}
