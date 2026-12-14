import React, { useEffect, useRef, useState } from 'react'
import {
  RotateCcw,
  CircleAlert,
  BookOpen,
  Brain,
  ShieldCheck,
  UserRound,
  CircleCheck,
  Zap,
  ChevronRight,
  Bot,
  X
} from 'lucide-react'
import { Waiting } from './settings.jsx'
import { timeline, promptFor, isReviewFailure } from './timeline.js'

// Duration and token-rate text, in the spirit of Pine's chat metrics. Up is what the model read
// before its first token; down is what it wrote afterwards.
const took = (ms) =>
  ms < 1000
    ? `${Math.round(ms)} ms`
    : ms < 60000
      ? `${(ms / 1000).toFixed(1)} s`
      : `${Math.floor(ms / 60000)}m ${Math.round((ms % 60000) / 1000)}s`
const rate = (n) =>
  n >= 10000
    ? `${Math.round(n / 1000)}k`
    : n >= 1000
      ? `${(n / 1000).toFixed(1)}k`
      : n >= 20
        ? String(Math.round(n))
        : n.toFixed(1)
const speeds = (s) => {
  const parts = []
  if (s.ttft && s.in) parts.push(`↑ ${rate((s.in * 1000) / s.ttft)} t/s`)
  const write = (s.ms || 0) - (s.ttft || 0)
  if (write > 0 && s.out) parts.push(`↓ ${rate((s.out * 1000) / write)} t/s`)
  return parts.join(' ')
}

const icons = { PA: Bot, Reader: BookOpen, Proposer: Brain, Policy: ShieldCheck, Approval: UserRound }
const display = (value) => (Array.isArray(value) ? value.join(', ') : String(value))
function BashDetails({ bash }) {
  return (
    <>
      <h4>Command · {bash.project}</h4>
      <pre>{bash.command}</pre>
      <h4>{bash.error ? 'Error' : 'Output'}</h4>
      <pre>{bash.error || bash.output || 'No output'}</pre>
    </>
  )
}

function More({ data }) {
  return (
    <details className="stepDetails">
      <summary>More details</summary>
      {data.bash ? (
        <BashDetails bash={data.bash} />
      ) : data.request && data.response ? (
        <>
          <h4>Request JSON</h4>
          <pre>{JSON.stringify(data.request, null, 2)}</pre>
          <h4>Response JSON · checked values only</h4>
          <pre>{JSON.stringify(data.response, null, 2)}</pre>
        </>
      ) : (
        <pre>{JSON.stringify(data, null, 2)}</pre>
      )}
    </details>
  )
}
function Questions({ questions, replies }) {
  return (
    <ol className="stepQuestions">
      {questions.map((q, i) => {
        const reply = replies?.[i]
        return (
          <li key={i}>
            <span>Q{(reply?.index ?? i) + 1}</span>
            <div>
              {promptFor(q)}
              {reply ? (
                <div className={'stepAnswer' + (!reply.valid ? ' failed' : '')}>
                  <small>Response</small>
                  {reply.valid
                    ? reply.outcome
                      ? 'Held for approval'
                      : display(reply.answer)
                    : reply.batchError || reply.issue || reply.outcome || 'Rejected'}
                </div>
              ) : (
                <small>
                  {q.field || q.type}
                  {(q.options ?? q.levels)?.length
                    ? ' · ' + (q.options ?? q.levels).join(' / ')
                    : q.min !== undefined
                      ? ' · ' + q.min + ' to ' + q.max
                      : ''}
                </small>
              )}
            </div>
          </li>
        )
      })}
    </ol>
  )
}
function Disclosure({ item, decide }) {
  const kind =
    item.field === 'full'
      ? 'entire input'
      : item.field || ({ summary: 'summary', text: 'answer', excerpt: 'excerpt' }[item.type] ?? 'excerpt')
  return (
    <div className="discloseStep">
      <strong>
        {item.inputId && 'Input #' + item.inputId + ' · '}
        {item.prompt}
      </strong>
      <pre>{item.excerpt}</pre>
      <p>
        Share this unverified {kind} with {item.destination} for this input? Any task still follows its own
        policy.
      </p>
      <button className="secondary" onClick={() => decide(item.token, false)}>
        Decline
      </button>{' '}
      <button className="primary" onClick={() => decide(item.token, true)}>
        Share {kind}
      </button>
      {(item.type === 'summary' || item.canSummarize) && item.inputId && (
        <button className="secondary" onClick={() => decide(item.token, true, true)}>
          Share as a summary for future searches with these models
        </button>
      )}
    </div>
  )
}

function Activity({ row }) {
  const { role, label, data, call, note } = row
  const Icon = call ? Zap : icons[role] || CircleCheck
  return (
    <details className="activity">
      <summary>
        <Icon />
        <strong>{call?.tool || role}</strong>
        <span>{[label, call?.title, note].filter(Boolean).join(' · ')}</span>
        <ChevronRight />
      </summary>
      {data.bash ? <BashDetails bash={data.bash} /> : <pre>{JSON.stringify(data, null, 2)}</pre>}
    </details>
  )
}

export function ReviewFailure({ trace, step, retry }) {
  const attempts = trace.steps.filter(isReviewFailure)
  // Older journals have failures without diagnostics. Match from the newest attempt.
  const offset = attempts.length - attempts.indexOf(step)
  const failure = trace.failures.at(-offset)
  const current = offset === 1 && trace.event.state === 'failed'
  return (
    <div className="reviewFailure" role={current ? 'alert' : undefined}>
      <div className="reviewFailureHeader">
        <strong>
          {current ? 'Error' : 'Previous error'}
          {trace.event.topic === 'proposer.command' && ' · Command #' + trace.event.id}
        </strong>
        {current && trace.canRetry && (
          <button onClick={retry}>
            <RotateCcw />
            Retry review
          </button>
        )}
      </div>
      <div>{step.outcome}</div>
      {failure ? (
        <details>
          <summary>Error details</summary>
          <p>Untrusted model output · owner only</p>
          <pre>
            {failure.exception} {failure.code} · {failure.message}
          </pre>
          {!failure.calls.length && <p>No tool call captured.</p>}
          {failure.calls.map((call, j) => (
            <pre key={j}>
              {call.name}
              {'\n'}
              {call.args}
            </pre>
          ))}
          {failure.omittedCalls && <p>{failure.omittedCalls} more calls omitted</p>}
        </details>
      ) : (
        <More data={step} />
      )}
    </div>
  )
}

export default function Timeline({ trace, retry, decide, deadline, compact = false, pending = false }) {
  const rows = timeline(trace, { chat: compact })
  return (
    <section className={compact ? 'turnSteps' : 'inputTimeline'}>
      {!compact && (
        <>
          <h3>Processing history</h3>
          <p>Reader answers are unverified. Policy checks their format and controls what can be shared.</p>
        </>
      )}
      {rows.map(
        (
          { role, label, round, questions, replies, agent, failed, data, reason, note, call, answer, item },
          i
        ) => {
          if (compact && rows[i].reply)
            return (
              <React.Fragment key={i}>
                <div className="bubble">{label}</div>
                {data.ms !== undefined && (
                  <div className="thinkingBox">
                    <span>{[data.model, took(data.ms), speeds(data)].filter(Boolean).join(' · ')}</span>
                    {compact && data.reasoning && (
                      <details>
                        <summary>Thinking points</summary>
                        <pre>{data.reasoning}</pre>
                      </details>
                    )}
                  </div>
                )}
              </React.Fragment>
            )
          if (compact && pending && data?.state === 'pending') return null
          if (compact && data?.proposerRequest)
            return (
              <React.Fragment key={i}>
                <PromptMessages request={data} />
                <details className="activity">
                  <summary>
                    <Zap />
                    <strong>Available tools</strong>
                    <span>{data.agent}</span>
                    <ChevronRight />
                  </summary>
                  <pre>{data.tools.join('\n')}</pre>
                </details>
              </React.Fragment>
            )
          if (compact) return <Activity key={i} row={rows[i]} />
          if (isReviewFailure(data))
            return (
              <article key={i} data-role={role}>
                <div className="stepIcon">
                  <CircleAlert />
                </div>
                <div className="stepBody">
                  <ReviewFailure trace={trace} step={data} retry={retry} />
                </div>
              </article>
            )
          const Icon = icons[role] || CircleCheck
          return (
            <article key={item?.token ?? i} data-role={role}>
              <div className="stepIcon">
                <Icon />
              </div>
              <div className="stepBody">
                <div className="stepHeading">
                  <strong>{role}</strong>
                  {round && <span>Round {round}</span>}
                  {agent && <span>{agent}</span>}
                </div>
                <div className="stepLabel">
                  {role === 'Proposer' && <span>Decision · </span>}
                  {data?.state === 'waiting' && deadline ? <Waiting deadline={deadline} /> : label}
                </div>
                {reason && <p>{reason}</p>}
                {note && <p>{note}</p>}
                {questions?.length > 0 && <Questions questions={questions} />}
                {replies &&
                  (failed ? (
                    <p className="failed">
                      {replies[0].batchError || 'No usable answers were recorded for this batch.'}
                    </p>
                  ) : (
                    <Questions questions={replies.map((x) => x.question)} replies={replies} />
                  ))}
                {call && (
                  <div className="stepCall">
                    {call.title && <strong>{call.title}</strong>}
                    <code>
                      {call.tool}
                      {call.project && ' · ' + call.project}
                    </code>
                  </div>
                )}
                {answer !== undefined && <div className="stepReleased">{display(answer)}</div>}
                {item && <Disclosure item={item} decide={decide} />}
                {data && <More data={data} />}
              </div>
            </article>
          )
        }
      )}
    </section>
  )
}

export function ProposerChat({ name, trace, close, app, decision, fileKey }) {
  const dialog = useRef(null)
  useEffect(() => {
    const node = dialog.current
    node.showModal()
    return () => node.close()
  }, [])
  const [text, setText] = useState('')
  const [sending, setSending] = useState(false)
  const [error, setError] = useState('')
  const scroll = useRef(false)
  const turns = [...(trace.earlier || []), trace]
    .flatMap((t) => [t, ...t.commands])
    .sort((a, b) => a.event.id - b.event.id)
  const latest = turns.at(-1)
  useEffect(() => {
    if (scroll.current && dialog.current) dialog.current.scrollTop = dialog.current.scrollHeight
  }, [latest.event.id, latest.steps.length, latest.event.state])
  async function submit(e) {
    e.preventDefault()
    if (!text.trim() || sending) return
    setSending(true)
    setError('')
    try {
      await app.run(
        'proposerCommand',
        { id: trace.event.id, text },
        () => {
          scroll.current = true
          setText('')
        },
        setError
      )
    } finally {
      setSending(false)
    }
  }
  return (
    <dialog
      ref={dialog}
      onScroll={(e) => {
        const el = e.currentTarget
        scroll.current = el.scrollHeight - el.scrollTop - el.clientHeight < 60
      }}
      className="proposerChat"
      aria-label={name + ' chat'}
      onKeyDown={(e) => e.stopPropagation()}
      onCancel={close}
      onMouseDown={(e) => e.stopPropagation()}
    >
      <header>
        <h2>
          <Brain /> {name} chat · Input #{trace.event.id}
        </h2>
        <button onClick={close} aria-label="Back to input">
          Back to input <X />
        </button>
      </header>
      {turns.map((turn) => (
        <div key={turn.event.id} className="transcript">
          {turn.event.parent && (
            <div className="bubble me">{JSON.parse(turn.event.metadata).ownerCommand}</div>
          )}
          {['dream.run', 'task.due'].includes(turn.event.topic) && (
            <div className="bubble me">
              {JSON.parse(turn.event.metadata).job?.title || JSON.parse(turn.event.metadata).name}
              <small>
                #{turn.event.id} · {turn.event.created}
              </small>
            </div>
          )}
          <Transcript
            name={name}
            trace={turn}
            fileKey={!turn.event.parent && fileKey}
            retry={() => app.run('retryReview', { id: turn.event.id }, null, setError)}
            decide={(token, approve, reuse) =>
              app.run('disclose', { id: turn.event.id, token, approve, reuse }, null, setError)
            }
          />
          {decision(turn.event.id)}
        </div>
      ))}
      <form className="commandBox" onSubmit={submit}>
        {error && <p role="alert">{error}</p>}
        <div className="inline">
          <textarea
            aria-label={'Command ' + name}
            placeholder={'Ask ' + name + ' to follow up on this input…'}
            maxLength={8000}
            value={text}
            disabled={sending}
            onChange={(e) => setText(e.target.value)}
            onKeyDown={(e) => {
              if (e.key === 'Enter' && !e.shiftKey && !e.nativeEvent.isComposing) submit(e)
            }}
          />
          <button className="primary" disabled={sending || !text.trim()}>
            Send command
          </button>
        </div>
      </form>
    </dialog>
  )
}

function Transcript({ name, trace, retry, decide, fileKey }) {
  const rows = timeline(trace, { chat: true })
  const requests = trace.steps.filter((s) => s.proposerRequest)
  const modelRun = trace.steps.some((s) => s.decision || s.outcome === 'Agentic review queued')
  return (
    <>
      {!requests.length && (
        <p className="muted">
          {trace.event.state === 'agent'
            ? 'Waiting for the first Proposer call…'
            : modelRun
              ? 'The original system prompt was not recorded for this input.'
              : 'No model prompt was recorded. These are the journalled processing steps.'}
        </p>
      )}
      {requests[0] && <PromptMessages request={requests[0]} first />}
      {fileKey && (
        <details className="localReference">
          <summary>Local file reference · not sent to Proposer</summary>
          <p>SHA-256 of the path relative to the watcher</p>
          <code>{fileKey}</code>
        </details>
      )}
      {rows.map((row, i) => {
        const { role, data, label, reason, questions, replies, answer, item, round } = row
        if (isReviewFailure(data)) return <ReviewFailure key={i} trace={trace} step={data} retry={retry} />
        if (row.reply)
          return (
            <div key={i} className="bubble">
              {label}
            </div>
          )
        if (data?.outcome === 'Command sent') return null
        if (data?.proposerRequest)
          return (
            <React.Fragment key={i}>
              {data !== requests[0] && <PromptMessages request={data} />}
              <div className="turnDivider">
                {name} · {data.agent}
              </div>
              <details className="activity">
                <summary>
                  <Zap />
                  <strong>Available tools</strong>
                  <span>{data.tools.join(' · ')}</span>
                  <ChevronRight />
                </summary>
                <pre>{data.tools.join('\n')}</pre>
              </details>
            </React.Fragment>
          )
        if (item) return <Disclosure key={item.token} item={item} decide={decide} />
        if (replies)
          return (
            <div className="bubble me" key={i}>
              <strong>Reader · {label}</strong>
              <small>Unverified{round ? ' · Round ' + round : ''}</small>
              <Questions questions={replies.map((r) => r.question)} replies={replies} />
            </div>
          )
        if (role === 'Proposer')
          return (
            <div key={i}>
              {reason && <div className="bubble">{reason}</div>}
              <Activity row={{ ...row, call: data.toolCall ? { tool: data.toolCall.name } : row.call }} />
              {questions?.length > 0 && <Questions questions={questions} />}
            </div>
          )
        return (
          <React.Fragment key={i}>
            <Activity row={row} />
            {answer !== undefined && (
              <div className="bubble me">
                <strong>{label}</strong>
                {display(answer)}
              </div>
            )}
          </React.Fragment>
        )
      })}
      {trace.event.state === 'agent' && <p role="status">Review in progress…</p>}
    </>
  )
}
function PromptMessages({ request, first = false }) {
  const context = request.inputContext
  return (
    <>
      {request.system && (
        <details className="systemPrompt">
          <summary>System prompt</summary>
          <pre>{request.system}</pre>
        </details>
      )}
      {(request.inputMessage || first || request.system) && (
        <details className="inputMessage">
          <summary>Input message{context && ' · ' + context.source}</summary>
          {request.inputMessage ? (
            <>
              {context?.sender && (
                <p>
                  <strong>Email from</strong> <span className="modelSender">{context.sender}</span>
                </p>
              )}
              <pre>{request.inputMessage}</pre>
              {context && <ModelContext context={context} />}
            </>
          ) : (
            <p>The input message was not recorded for this turn.</p>
          )}
        </details>
      )}
    </>
  )
}

function ModelContext({ context }) {
  const entries = [
    ['Source description', context.description],
    ['Available fields', context.fields?.join(', ')],
    ['Projects', context.projects.join(', ')],
    ['Default project', context.defaultProject],
    ['Workspace documents', context.documents.join('\n')],
    [
      'Character limits',
      context.characterLimits &&
        Object.entries(context.characterLimits)
          .map(([file, limit]) => file + ' · ' + limit)
          .join('\n')
    ]
  ]
  return (
    <dl className="modelContext">
      {entries.map(([label, value]) =>
        value ? (
          <React.Fragment key={label}>
            <dt>{label}</dt>
            <dd>{value}</dd>
          </React.Fragment>
        ) : null
      )}
    </dl>
  )
}
