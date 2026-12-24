import React from 'react'
import { pipeLabel, pipeLines } from '../src/approval-labels.js'
import { capturedGaps, editDiff, highlightedLines } from '../src/diff-highlight.js'

export function isTextEdit(call) {
  return (
    ['edit', 'workspace.edit', 'files.edit'].includes(call?.tool) &&
    typeof call.before === 'string' &&
    typeof call.after === 'string'
  )
}

export function ScheduleChange({ op, name }) {
  if (op.stale) return <p>This request is no longer available for approval.</p>
  const { title, target, repeat = 'weekly', days, time, timeZone, date, endDate, inputId, newChat } = op.call
  const weekdays = ['Sun', 'Mon', 'Tue', 'Wed', 'Thu', 'Fri', 'Sat']
  const frequency =
    repeat === 'weekly'
      ? new Set(days).size === 7
        ? 'Daily'
        : 'Weekly · ' + days.map((day) => weekdays[day]).join(', ')
      : repeat[0].toUpperCase() + repeat.slice(1)
  return (
    <Arguments
      call={{
        Task: title,
        Project: name(target),
        ...(repeat === 'file'
          ? { Trigger: 'When the file from Input #' + inputId + ' changes' }
          : {
              When: frequency + ' at ' + time + ' · ' + (timeZone || 'Local time'),
              ...(date && { [repeat === 'once' ? 'Date' : 'Starts']: date }),
              ...(endDate && { Ends: endDate })
            }),
        Chat: newChat ? 'New chat each run' : 'Reuse schedule chat'
      }}
    />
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

export function FileChanges({ op, applied = false, excerpt = false }) {
  if (!excerpt && op.stale) return <p>This request is no longer available for approval.</p>
  const patch = editDiff(op.before, op.after, { excerpt })
  if (!patch)
    return (
      <>
        <h4>{excerpt ? 'Matched text' : applied ? 'Before' : 'Current file'}</h4>
        <pre>{op.before}</pre>
        <h4>{excerpt ? 'Replacement' : applied ? 'After' : 'File after approval'}</h4>
        <pre>{op.after}</pre>
      </>
    )
  return (
    <Changes
      {...patch}
      label={excerpt ? 'Requested edit' : applied ? 'Applied changes' : 'Proposed changes'}
    />
  )
}

function Context({ text, first, last }) {
  const lines = text.split('\n')
  const [top, setTop] = React.useState(0)
  const [bottom, setBottom] = React.useState(lines.length)
  const context = (start, end) =>
    lines
      .slice(start, end)
      .map((line) => ' ' + line)
      .join('\n')
  return (
    <>
      {top > 0 && <span>{context(0, top)}</span>}
      {top < bottom && !first && (
        <button type="button" onClick={() => setTop(Math.min(bottom, top + 10))}>
          Show more below
        </button>
      )}
      {top < bottom && !last && (
        <button type="button" onClick={() => setBottom(Math.max(top, bottom - 10))}>
          Show more above
        </button>
      )}
      {bottom < lines.length && <span>{context(bottom, lines.length)}</span>}
    </>
  )
}

export function Changes({ diff, content, gaps = capturedGaps(diff, content), label }) {
  if (!label && !diff.startsWith('===')) return <pre>{diff}</pre>
  const lines = highlightedLines(diff)
  const hidden = new Map(gaps.map((gap) => [gap.at, gap.text]))
  const blocks = []
  // Group consecutive lines to keep large additions and removals cheap.
  let kind
  let parts = []
  let plain = ''
  function flush() {
    if (kind === undefined) return
    blocks.push(
      <span key={blocks.length} className={kind}>
        {parts}
        {plain}
      </span>
    )
    kind = undefined
    parts = []
    plain = ''
  }
  for (let i = 0; i <= lines.length; i++) {
    if (hidden.has(i)) {
      flush()
      const text = hidden.get(i)
      blocks.push(
        <Context
          key={'gap' + i + text}
          text={text}
          first={i === 0 || (!label && i === 3)}
          last={i === lines.length}
        />
      )
    }
    if (i === lines.length) break
    const { text, marks } = lines[i]
    const style =
      (!label && i < 3) || text.startsWith('Requested edit')
        ? 'range'
        : { '+': 'addition', '-': 'removal', '@': 'range' }[text[0]] || ''
    if (kind !== style) {
      flush()
      kind = style
    } else plain += '\n'
    let cursor = 0
    for (const [start, end] of marks) {
      parts.push(
        plain + text.slice(cursor, start),
        <mark key={i + '-' + start}>{text.slice(start, end)}</mark>
      )
      plain = ''
      cursor = end
    }
    plain += text.slice(cursor)
  }
  flush()
  return (
    <pre className="approvalDiff" aria-label={label}>
      {blocks}
    </pre>
  )
}

export function PipeReview({ pipe, compact = false }) {
  if (!pipe) return null
  const badge = <span className="pipeBadge">{pipeLabel}</span>
  if (compact) return badge
  return (
    <div className="pipeReview">
      {badge}
      <span>
        {pipe.privateRead
          ? `Approving sends the contents of ${pipe.privateRead.path} as the email body. This read stays private from the agent.`
          : `Check the source and proposed action. Approval covers only step ${pipe.step}.`}
      </span>
      <details>
        <summary>Inspect pipe · {pipe.steps.map((s) => s.name).join(' → ')}</summary>
        {pipeLines(pipe).map((line, i) => (
          <pre key={i} className={i + 1 === pipe.step ? 'pipeCurrent' : ''}>
            {line}
          </pre>
        ))}
      </details>
    </div>
  )
}
