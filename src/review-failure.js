// Provider errors may include private URLs, bodies or credentials. Only host-defined
// messages are safe to retain. Keep rejected calls separate from model history.
const safe =
  /^(?:HTTP \d{3}|fetch failed|Response too large|Invalid model response|Expected one offered proposer tool|Malformed tool arguments|Review changed|Invalid (?:proposer call|reply|proposal|output|memory note|task|reader batch)|Unavailable project|Unexpected arguments|Output disabled|Connection busy\. Try again shortly\.|Output is off for this connection)$/

function argumentPreview(args) {
  try {
    const text = typeof args === 'string' ? args : (JSON.stringify(args) ?? '(missing)')
    return text.length > 16000 ? text.slice(0, 16000) + '… (truncated)' : text
  } catch {
    return '(arguments too deeply nested to display)'
  }
}

export function recordFailure(bus, id, error, call) {
  const timeout = error?.name === 'TimeoutError'
  const exception = [
    'TimeoutError',
    'Error',
    'TypeError',
    'SyntaxError',
    'RangeError',
    'AbortError'
  ].includes(error?.name)
    ? error.name
    : 'Error'
  const message = timeout
    ? 'Model request timed out after retry.'
    : safe.test(error?.message)
      ? error.message
      : 'Unexpected review error (private details omitted)'
  const code = error?.cause?.code ?? error?.code
  const calls = error?.reviewCalls ?? (Array.isArray(call) ? call : call ? [call] : [])
  const detail = {
    exception,
    message,
    ...(/^(?:E[A-Z0-9_]+|UND_ERR_[A-Z_]+)$/.test(code) && { code }),
    calls: calls.slice(0, 4).map(({ name, args }) => ({
      name: typeof name === 'string' ? name.slice(0, 200) : '(missing)',
      args: argumentPreview(args)
    })),
    ...(calls.length > 4 && { omittedCalls: calls.length - 4 })
  }
  bus.transaction(() => {
    bus.run('INSERT INTO review_failures(event,detail) VALUES(?,?)', id, JSON.stringify(detail))
    bus.log(id, { actor: 'proposer', outcome: 'Review failed. ' + message })
    bus.run("UPDATE events SET state='failed' WHERE id=? AND state='agent'", id)
  })
}

// Also recognise pre-diagnostic failures such as those in older local journals.
export function canRetry(bus, id) {
  return !!bus.one(
    `SELECT 1 FROM events e JOIN quarantine q ON q.event=coalesce(e.parent,e.id)
    WHERE e.id=? AND e.state='failed' AND e.topic IN ('email.received','file.changed','plugin.input','calendar.changed','proposer.command')
    AND NOT EXISTS (SELECT 1 FROM operations WHERE event=e.id)
    AND NOT EXISTS (SELECT 1 FROM interviews WHERE event=e.id AND pending!='[]')
    AND NOT EXISTS (SELECT 1 FROM events WHERE parent=e.id AND topic!='proposer.command')
    AND EXISTS (SELECT 1 FROM trace WHERE event=e.id AND json_extract(detail,'$.actor')='proposer'
      AND json_extract(detail,'$.outcome') LIKE 'Review failed.%')`,
    id
  )
}

export function retryReview(bus, id) {
  bus.transaction(() => {
    if (!canRetry(bus, id)) throw Error('This review cannot be retried.')
    bus.run("UPDATE events SET state='agent' WHERE id=?", id)
    bus.log(id, { actor: 'owner', outcome: 'Retry requested' })
  })
}
