import { DisclosurePreview } from './disclosure.jsx'
import React from 'react'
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
  Bot
} from 'lucide-react'
import { toolLabel } from '../src/tool-catalog.js'
import { PipeReview, CallFields, FileChanges, isTextEdit } from './approval.jsx'
import { Waiting } from './settings.jsx'
import { reviewStatus, timeline, promptFor, isReviewFailure } from './timeline.js'

// Duration and token-rate text, in the spirit of Pine's chat metrics. Up is what the model read
// before its first token; down is what it wrote afterwards.
export const took = (ms) =>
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
export const speeds = (s) => {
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
                    ? reply.sharing || display(reply.answer)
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
export function Disclosure({ item, decide }) {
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
      <PipeReview pipe={item.pipe} />
      <DisclosurePreview item={item} />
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
    </div>
  )
}

function ToolDetails({ row, app, inChat = false }) {
  const { call, operation, version, compact } = row
  const { project, path, tool, ...fields } = call
  const file = operation?.file || path
  const memory = project === '@memory'
  const entries = memory ? app.memory : app.projects.find((p) => p.id === project)?.entries
  const available =
    operation?.file && operation.sandbox !== 0 && entries?.some((e) => e.file === file && e.editable)
  const target = [project, file].filter(Boolean).join(' · ')
  const content = version ? (
    <FileChanges op={version} applied />
  ) : Object.keys(fields).some((k) => k !== 'reason' && fields[k] !== undefined) ? (
    <CallFields call={{ tool, ...fields }} />
  ) : tool === 'memory.note' ? (
    <p>Note text unavailable in this record.</p>
  ) : null
  if (!target && !content) return null
  return (
    <div className="stepCall">
      {(!inChat || (row.data.toolCall && row.data.toolCall.name !== tool)) && <code>{tool}</code>}
      {available ? (
        <button
          className="fileLink"
          title="Open current file"
          onClick={() => (memory ? app.go('Memory', null, file) : app.go('Projects', project, file))}
        >
          {target}
        </button>
      ) : (
        target && <code>{target}</code>
      )}
      {operation && row.data.child && (
        <button className="quiet" onClick={() => app.open({ type: 'trace', id: operation.event })}>
          View proposal #{operation.event} · {operation.state}
        </button>
      )}
      {compact && content && !version && !(inChat && isTextEdit(call)) ? (
        <details>
          <summary>Tool arguments</summary>
          {content}
        </details>
      ) : (
        content
      )}
    </div>
  )
}

function Activity({ row, app }) {
  const { role, label, data, call, note } = row
  const Icon = row.warning ? CircleAlert : call ? Zap : icons[role] || CircleCheck
  return (
    <details className="activity">
      <summary>
        <Icon />
        <strong>{data.toolCall?.name || call?.tool || role}</strong>
        <span>{[label, call?.title, note].filter(Boolean).join(' · ')}</span>
        <ChevronRight />
      </summary>
      {call && <ToolDetails row={row} app={app} inChat />}
      {data.bash ? (
        <BashDetails bash={data.bash} />
      ) : isTextEdit(call) ? (
        <details>
          <summary>Raw activity</summary>
          <pre>{JSON.stringify(data, null, 2)}</pre>
        </details>
      ) : (
        <pre>{JSON.stringify(data, null, 2)}</pre>
      )}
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

export default function Timeline({ app, trace, retry, decide, deadline }) {
  const rows = timeline(trace)
  return (
    <section className="inputTimeline">
      <h3>Processing history</h3>
      <ReviewStatus trace={trace} />
      <p>Reader answers are unverified. Policy checks their format and controls what can be shared.</p>
      {rows.map(
        (
          { role, label, round, questions, replies, agent, failed, data, reason, note, call, answer, item },
          i
        ) => {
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
          const Icon = rows[i].warning ? CircleAlert : icons[role] || CircleCheck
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
                <div className={rows[i].warning ? 'stepLabel failed' : 'stepLabel'}>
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
                {call && <ToolDetails row={rows[i]} app={app} />}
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

export function ReviewStatus({ trace }) {
  const status = reviewStatus(trace)
  return (
    status && (
      <p role="status">
        <strong>{status}</strong>
      </p>
    )
  )
}

export function Transcript({ app, name, trace, retry, fileKey }) {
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
        if (row.reply || item || data?.steer) return null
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
                  <span>{data.tools.length}</span>
                  <ChevronRight />
                </summary>
                <ul className="availableTools">
                  {data.tools.map((tool, index) => (
                    <li key={index}>{toolLabel(tool)}</li>
                  ))}
                </ul>
              </details>
            </React.Fragment>
          )
        if (row.warning && !replies)
          return (
            <div key={i} className="bubble me failed">
              <strong>
                {role} · {label}
              </strong>
              <p>{row.note}</p>
              <More data={data} />
            </div>
          )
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
              <Activity row={row} app={app} />
              {questions?.length > 0 && <Questions questions={questions} />}
            </div>
          )
        return (
          <React.Fragment key={i}>
            <Activity row={row} app={app} />
            {answer !== undefined && (
              <div className="bubble me">
                <strong>{label}</strong>
                {display(answer)}
              </div>
            )}
          </React.Fragment>
        )
      })}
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
