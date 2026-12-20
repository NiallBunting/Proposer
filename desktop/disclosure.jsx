import React from 'react'

// Only reformat complete fileContext snapshots. Never hide extra fields or duplicate keys.
function snapshot(item) {
  if (item.field !== 'full') return
  let data
  try {
    data = JSON.parse(item.excerpt)
  } catch {
    return
  }
  if (!data || typeof data.path !== 'string' || typeof data.change !== 'string') return
  const key = data.change === 'removed' ? 'previousFile' : 'file'
  const fields = ['path', 'change', 'modified', 'diff', key]
  if (
    typeof data[key] === 'string' &&
    Object.entries(data).every(([name, value]) => fields.includes(name) && typeof value === 'string') &&
    JSON.stringify(data, null, 2) === item.excerpt
  )
    return data
}

function Changes({ diff }) {
  if (!diff.startsWith('===') || !diff.includes('\n@@ ')) return <pre>{diff}</pre>
  return (
    <pre className="approvalDiff">
      {diff
        .split('\n')
        .slice(3)
        .map((line, i) => (
          <span key={i} className={{ '+': 'addition', '-': 'removal', '@': 'range' }[line[0]]}>
            {line}
          </span>
        ))}
    </pre>
  )
}

export function DisclosurePreview({ item, className }) {
  const data = snapshot(item)
  const raw = <pre className={className}>{item.excerpt}</pre>
  if (!data) return raw
  return (
    <div className="fileDisclosure">
      <dl className="approvalFields">
        <dt>Path</dt>
        <dd>{data.path}</dd>
        <dt>Change</dt>
        <dd>{data.change}</dd>
        {data.modified !== undefined && (
          <>
            <dt>Modified</dt>
            <dd>{data.modified}</dd>
          </>
        )}
      </dl>
      {data.diff !== undefined && (
        <>
          <h4>Changes</h4>
          <Changes diff={data.diff} />
        </>
      )}
      <h4>{data.change === 'removed' ? 'Previous file contents' : 'File contents'}</h4>
      <pre>{data.file ?? data.previousFile}</pre>
      <details>
        <summary>Exact input to share (JSON)</summary>
        {raw}
      </details>
    </div>
  )
}
