// Keep the journal in order. Legacy classifier runs have a request and a
// preflight record before every answer, newer runs have one request per round.
const labels = {
  topic: 'Give me a one-word summary of the subject.',
  select: 'Which candidate should be kept?',
  kind: 'What is the intent?'
}
export const promptFor = (q) => q.prompt || labels[q.id] || q.id || q.type
const isText = (q) => ['text', 'summary', 'excerpt'].includes(q.type)
function method(backend, questions) {
  if (backend === 'systemone') return 'Ask Jev · System One'
  if (backend === 'safetype') return 'Ask SafeTypes'
  if (backend === 'jev') return 'Ask Jev to choose from defined options'
  if (questions.every(isText)) return 'Request text for your approval'
  if (questions.some(isText)) return 'Ask bounded questions and request text'
  return 'Ask bounded questions'
}
const states = {
  pending: 'Requested owner approval',
  authorised: 'Authorised',
  rejected: 'Rejected',
  executed: 'Change applied',
  writing: 'Writing the change',
  evaluating: 'Sent for model review',
  blocked: 'Blocked',
  skipped: 'Skipped',
  conflict: 'The file changed before execution',
  failed: 'Failed'
}

export const isReviewFailure = (step) =>
  step?.actor === 'proposer' && step.outcome?.startsWith('Review failed.')

export function timeline(trace, { chat = false } = {}) {
  const { steps } = trace
  const rows = []
  const add = (role, label, data, extra = {}) => rows.push({ role, label, data, ...extra })
  for (let i = 0; i < steps.length; i++) {
    const s = steps[i]
    if (isReviewFailure(s)) {
      add('Error', s.outcome, s)
      continue
    }
    if (s.actor === 'workspace') {
      const command = s.bash?.command.replace(/\s+/g, ' ').trim()
      const preview = command?.length > 80 ? command.slice(0, 79) + '…' : command
      add('Workspace', preview ? preview + ' · ' + s.outcome : s.outcome, s)
      continue
    }
    if (s.state === 'waiting') {
      // A completed or cancelled wait has its own journal entry.
      if (i === steps.length - 1) add('Watcher', 'Waiting', s)
      continue
    }
    if (s.state === 'waited') {
      add('Watcher', `Waited ${s.secs} second${s.secs === 1 ? '' : 's'}`, s)
      continue
    }
    if (s.proposerRequest) {
      if (chat || s.actor === 'pa') add(s.actor === 'pa' ? 'PA' : 'Proposer', 'Available tools', s)
      continue
    }
    if (s.reader || ['Agentic review queued', 'Proposer review queued'].includes(s.outcome)) continue
    if (s.actor === 'proposer' && steps[i + 1]?.gate === 'request' && steps[i + 2]?.question) {
      const q = steps[i + 2].question
      if (q.type !== 'hint') add('Proposer', 'Ask a bounded question', s, { questions: [q] })
      i++
      continue
    }
    if (s.decision === 'ask' || s.outcome === 'Requested reader batch') {
      const questions =
        s.questions ?? steps.filter((x) => x.question && x.round === s.round).map((x) => x.question)
      const backend = s.backend ?? steps[i + 1]?.backend
      add('Proposer', questions.length ? method(backend, questions) : s.outcome, s, {
        questions,
        round: s.round,
        reason: s.reason
      })
      continue
    }
    if (s.question) {
      const replies = [s]
      while (s.round && steps[i + 1]?.question && steps[i + 1].round === s.round) replies.push(steps[++i])
      const hint = s.question.type === 'hint'
      const invalid = replies.filter((x) => !x.valid).length
      const held = replies.filter((x) => x.valid && x.outcome).length
      const failed =
        replies.every((x) => x.batchError) ||
        (invalid === replies.length && invalid > 1 && replies.every((x) => !x.issue))
      const check = steps[i - replies.length]?.gate === 'request' ? steps[i - replies.length] : undefined
      const retry = steps[i + 1]?.decision === 'retry' ? steps[++i] : null
      add(
        'Reader',
        s.attempt === 2
          ? hint
            ? 'Corrected one-word summary'
            : 'Correction attempt'
          : hint
            ? 'One-word summary'
            : ['systemone', 'jev'].includes(s.backend)
              ? 'Jev answers'
              : 'Answers',
        { request: replies.map((x) => x.question), response: replies.map(({ question, ...rest }) => rest) },
        {
          round: s.round,
          replies,
          agent: [...new Set(replies.map((r) => r.agent).filter(Boolean))].join(' · '),
          failed
        }
      )
      const counts = []
      if (replies.length - invalid - held) counts.push(replies.length - invalid - held + ' validated')
      if (invalid) counts.push(invalid + ' rejected')
      if (held) counts.push(held + ' held for approval')
      add(
        'Policy',
        counts.join(' · '),
        {
          check,
          retry,
          checks: replies.map((x) => ({
            valid: x.valid,
            issue: x.issue ?? x.batchError,
            allowed: x.question.allowed
          }))
        },
        {
          note: invalid
            ? retry || (hint && steps[i + 1]?.attempt === 2)
              ? retry
                ? 'Retry ' + retry.correction.errors.map((x) => 'Q' + x.question).join(', ') + ' once.'
                : 'One correction requested.'
              : hint
                ? 'The topic was not accepted.'
                : 'Rejected answers become Unknown.'
            : null
        }
      )
      continue
    }
    if (s.reply) {
      add(s.actor === 'proposer' ? 'Proposer' : 'PA', s.reply, s, { reply: true })
      continue
    }
    if (s.state === 'refreshed') {
      add('Approval', 'Updated proposal for the changed file', s, { call: s.selected })
      continue
    }
    if (s.selected) {
      if (s.actor === 'proposer' && steps[i - 1]?.decision !== 'propose')
        add('Proposer', 'Propose a change', s, { call: s.selected })
      add(
        'Policy',
        { ask: 'Require owner approval', allow: 'Allowed by policy', off: 'Blocked by policy' }[s.policy] ??
          s.policy,
        s,
        { call: s.actor === 'proposer' ? null : s.selected }
      )
      continue
    }
    if (s.actor === 'owner' && s.round) {
      const item = trace.interview?.[s.round - 1]?.[s.index]
      add('Approval', s.outcome, s, { round: s.round, note: item?.question.prompt, answer: item?.answer })
      continue
    }
    const role =
      s.actor === 'owner' || s.state === 'pending'
        ? 'Approval'
        : s.actor === 'pa'
          ? 'PA'
          : s.model || s.choice
            ? 'Reviewer'
            : s.actor === 'proposer'
              ? 'Proposer'
              : s.gate
                ? 'Policy'
                : s.state
                  ? 'Execution'
                  : s.actor || 'System'
    const label =
      s.actor === 'owner' && s.state === 'authorised'
        ? 'Approved by owner'
        : s.outcome || s.error || states[s.state] || s.state || s.reply || 'Recorded'
    add(role, label, s, { reason: s.reason, call: s.decision === 'propose' ? s : null })
  }
  for (const item of trace.disclosures ?? [])
    add('Approval', 'Waiting for your decision', null, { round: item.round, item })
  return rows
}
