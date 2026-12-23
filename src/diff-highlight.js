import { structuredPatch, diffWordsWithSpace } from 'diff'

// Compare adjacent removal/addition runs together so an extra line doesn't
// shift every subsequent pair. Keep offsets in UTF-16 for both JS and Android.
export function highlightedLines(diff) {
  let offset = 0
  const lines = diff.split('\n').map((text) => {
    const line = { text, offset, marks: [] }
    offset += text.length + 1
    return line
  })
  const deadline = Date.now() + 40
  let budget = 512
  const header = diff.startsWith('===') ? 3 : 0
  for (let i = header; i < lines.length && budget > 0;) {
    if (!lines[i].text.startsWith('-')) {
      i++
      continue
    }
    const old = []
    const next = []
    while (i < lines.length) {
      const line = lines[i]
      if (line.text.startsWith('-') && !next.length) old.push(line)
      else if (line.text.startsWith('+')) next.push(line)
      else if (!line.text.startsWith('\\ No newline') && line.text !== 'No trailing newline in excerpt') break
      i++
    }
    if (!next.length) continue
    const timeout = deadline - Date.now()
    if (timeout <= 0) break
    if (lines[i - 1].offset + lines[i - 1].text.length - old[0].offset > 32000) continue
    const body = (rows) => rows.map((line) => line.text.slice(1)).join('\n')
    const parts = diffWordsWithSpace(body(old), body(next), { timeout, maxEditLength: 512 })
    if (!parts) continue
    for (const [rows, skip] of [
      [old, 'added'],
      [next, 'removed']
    ]) {
      let row = 0
      let column = 1 // Skip the diff sign.
      for (const part of parts) {
        if (part[skip]) continue
        const fragments = part.value.split('\n')
        for (const [index, fragment] of fragments.entries()) {
          if (index) {
            row++
            column = 1
          }
          const end = column + fragment.length
          if ((part.added || part.removed) && fragment && (column > 1 || end < rows[row].text.length)) {
            rows[row].marks.push([column, end])
            if (!--budget) return lines
          }
          column = end
        }
      }
    }
  }
  return lines
}

export function diffHighlights(diff) {
  return highlightedLines(diff).flatMap(({ offset, marks }) =>
    marks.map(([start, end]) => [offset + start, offset + end])
  )
}

// Each omitted interval is shared by the hunks on either side. Only use
// text already available for this preview, including for excerpt-only calls.
export function editDiff(before, after, { excerpt = false, phone = false } = {}) {
  const patch = structuredPatch('', '', before, after, '', '', { context: 3, timeout: 100 })
  if (!patch) return
  if (!patch.hunks.length) return { diff: 'No text changes.', gaps: [] }
  const lines = []
  const ranges = []
  for (const h of patch.hunks) {
    ranges.push({ at: lines.length, start: h.newStart, count: h.newLines })
    if (excerpt) {
      if (!phone) lines.push('Requested edit · matched text → replacement')
    } else if (phone) lines.push(`@@ -${h.oldStart} +${h.newStart} @@`)
    else lines.push(`@@ -${h.oldStart},${h.oldLines} +${h.newStart},${h.newLines} @@`)
    for (const line of h.lines) {
      if (excerpt && line.startsWith('\\')) {
        if (before.endsWith('\n') !== after.endsWith('\n')) lines.push('No trailing newline in excerpt')
      } else lines.push(line)
    }
  }
  return { diff: lines.join('\n'), gaps: contextGaps(after, ranges, lines.length) }
}

// A saved unified diff has line numbers for the captured (new) file.
// Never reopen the path or substitute live contents.
export function capturedGaps(diff, content) {
  if (typeof content !== 'string' || !diff.startsWith('===')) return []
  const lines = diff.split('\n')
  const ranges = []
  for (const [at, line] of lines.entries()) {
    const match = /^@@ -\d+(?:,\d+)? \+(\d+)(?:,(\d+))? @@/.exec(line)
    if (match) ranges.push({ at, start: Number(match[1]), count: Number(match[2] ?? 1) })
  }
  return ranges.length ? contextGaps(content, ranges, lines.length) : []
}

function contextGaps(content, ranges, end) {
  const lines = content.split('\n')
  if (lines.at(-1) === '') lines.pop()
  const gaps = []
  let cursor = 0
  for (const { at, start, count } of ranges) {
    const index = count ? start - 1 : start
    if (index < cursor || index + count > lines.length) return []
    if (index > cursor) gaps.push({ at, text: lines.slice(cursor, index).join('\n') })
    cursor = index + count
  }
  if (cursor < lines.length) gaps.push({ at: end, text: lines.slice(cursor).join('\n') })
  return gaps
}
