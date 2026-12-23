import { searchTools } from './plugins.js'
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

const readerName = (backend) =>
  ({ systemone: 'Jev', jev: 'Jev', safetype: 'SafeTypes', text: 'the text reader' })[backend] || 'the reader'

export function reviewStatus(trace) {
  if (trace.work?.waitingForProvider) return 'PA is waiting for the LLM provider to respond…'
  const last = trace.steps.at(-1)
  switch (trace.event?.state) {
    case 'agent':
      if (last?.decision === 'ask' || last?.decision === 'retry') {
        const request = trace.steps.findLast((x) => x.decision === 'ask' && x.round === last.round)
        return (
          'Waiting for ' +
          readerName(request?.backend) +
          ' · Round ' +
          last.round +
          (last.decision === 'retry' ? ' · Correction requested' : '')
        )
      }
      return last?.proposerRequest ? 'Waiting for Proposer to respond…' : 'Review in progress…'
    case 'disclosure':
      return 'Waiting for you to share or decline the reader’s answer.'
    case 'pending':
      return 'Waiting for your approval decision.'
    case 'evaluating':
      return 'Waiting for model review.'
  }
}

export function timeline(trace, { chat = false } = {}) {
  const { steps } = trace
  const rows = []
  // A single operation per event can be refreshed, reviewed and decided.
  // Keep the journal intact, but render the current decision only.
  const approval = steps.findLast(
    (x) =>
      x.state === 'pending' ||
      x.state === 'superseded' ||
      x.state === 'rejected' ||
      (x.actor === 'owner' && ['authorised', 'dispatching'].includes(x.state))
  )
  const decisions = steps.filter((x) => x.actor === 'owner' && x.round)

  const add = (role, label, data, extra = {}) => rows.push({ role, label, data, ...extra })
  for (let i = 0; i < steps.length; i++) {
    const s = steps[i]
    // Older journals recorded the HTTP error separately from delivery state.
    if (
      s.error &&
      steps[i + 1]?.state === 'uncertain' &&
      steps.some((x) => searchTools.includes(x.selected?.tool))
    )
      continue
    if (s.state === 'uncertain' && steps.some((x) => searchTools.includes(x.selected?.tool))) {
      const error = steps[i - 1]?.error
      add('Execution', 'Search failed' + (error ? ' — ' + error : ''), s)
      continue
    }
    if (s.state === 'pending' && s !== approval) continue
    if (s.gate === 'execution' && s.approved && s.outcome === 'Recheck permission · ask' && approval) continue
    if (s === approval && s.state !== 'pending') {
      const request = steps.find((x) => x.gate === 'proposal' && x.policy === 'ask')
      add(
        'Approval',
        s.outcome || (s.state === 'rejected' ? 'Rejected' : 'Approved by owner'),
        request ? { ...s, request } : s
      )
      continue
    }
    if (isReviewFailure(s)) {
      add('Error', s.outcome, s)
      continue
    }
    if (s.actor === 'workspace') {
      const command = s.bash?.command?.replace(/\s+/g, ' ').trim()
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
      const label = questions.length ? method(backend, questions) : s.outcome
      const match = s.toolCall?.args?.inputId
      add('Proposer', match ? label + ' · Input #' + match : label, s, {
        questions,
        round: s.round,
        reason: s.reason
      })
      // The host reserves Unknown before dispatch. Only a reader step proves a reply.
      if (s.decision === 'ask' && (i < steps.length - 1 || trace.event?.state !== 'agent')) {
        const answered = new Set()
        for (let j = i + 1; j < steps.length; j++) {
          const next = steps[j]
          if (next.proposerRequest || next.decision === 'ask') break
          if (next.question && next.round === s.round) answered.add(next.index)
        }
        const missing = questions.flatMap((_, n) => (answered.has(n) ? [] : [n]))
        if (missing.length) {
          const unknown = missing.every((n) => trace.interview?.[s.round - 1]?.[n]?.answer === 'Unknown')
          add(
            'Reader',
            'No reply recorded from ' + readerName(backend),
            { round: s.round, missing: missing.map((n) => n + 1) },
            {
              round: s.round,
              missingReply: true,
              warning: true,
              note:
                missing.map((n) => 'Q' + (n + 1)).join(', ') +
                (unknown ? ' remained Unknown.' : ' unanswered.') +
                ' No cause was recorded for these questions.'
            }
          )
        }
      }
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
              : s.backend === 'safetype'
                ? 'SafeTypes answers'
                : 'Answers',
        { request: replies.map((x) => x.question), response: replies.map(({ question, ...rest }) => rest) },
        {
          round: s.round,
          replies: replies.map((r) => {
            if (!r.valid || !r.outcome) return r
            const decided = decisions.some((x) => x.round === r.round && x.index === r.index)
            const pending = trace.disclosures?.some((x) => x.round === r.round && x.index === r.index)
            return {
              ...r,
              sharing: decided ? 'See sharing decision below' : pending ? 'Private until shared' : 'Withheld'
            }
          }),
          agent: [...new Set(replies.map((r) => r.agent).filter(Boolean))].join(' · '),
          warning: invalid > 0,
          failed
        }
      )
      const unavailable = replies.filter((x) => x.batchError).length
      const counts = []
      if (replies.length - invalid - held)
        counts.push(replies.length - invalid - held + ' passed format checks')
      if (unavailable) counts.push(unavailable + ' unavailable for checking')
      if (invalid > unavailable) counts.push(invalid - unavailable + ' rejected')
      if (held) counts.push('Only text you share can reach Proposer')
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
          round: s.round,
          validation: true,
          warning: invalid > 0,
          note: invalid
            ? retry || (hint && steps[i + 1]?.attempt === 2)
              ? retry
                ? 'Retry ' + retry.correction.errors.map((x) => 'Q' + x.question).join(', ') + ' once.'
                : 'One correction requested.'
              : hint
                ? 'The topic was not accepted.'
                : 'Proposer gets Unknown for each missing or rejected answer.'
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
      if (s.policy === 'ask' && approval) {
        if (s.actor !== 'proposer')
          add(s.actor === 'pa' ? 'PA' : 'Proposer', 'Propose ' + s.selected.tool, s, { call: s.selected })
        continue
      }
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
      const label = item?.inputId ? s.outcome + ' · Input #' + item.inputId : s.outcome
      add('Approval', label, s, { round: s.round, note: item?.question.prompt, answer: item?.answer })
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
  const operations = new Map(trace.operations?.map((op) => [op.event, op]))
  const shown = new Set()
  for (const row of rows) {
    const s = row.data
    if (!s) continue
    const op = operations.get(s.child ?? trace.event?.id)
    const tool = s.selected?.tool ?? s.tool
    // Inspection tokens can precede a different operation on the same event.
    if (op && (s.token ? s.token === op.token : tool === op.call.tool && s.policy !== 'off')) {
      row.operation = op
      row.call = op.call
      row.compact = shown.has(op)
      shown.add(op)
      if (s.state === 'executed' && trace.version?.file === op.file) row.version = trace.version
    } else if (s.toolCall?.args && !s.questions && !row.questions && !row.reply) {
      row.call = { ...s.toolCall.args, tool: s.tool || s.toolCall.name }
    } else if (row.call === s) {
      const { tool, project, title } = s
      row.call = { tool, project, ...(title && { title }) }
    }
  }
  return rows
}
