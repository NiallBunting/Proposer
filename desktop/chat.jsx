import { PipeReview, CallFields, ScheduleChange } from './approval.jsx'
import { toolIcons } from './tool-icons.js'
import { activeModels } from '../src/models.js'
import React, { useEffect, useState, useRef, useMemo, useSyncExternalStore } from 'react'
import {
  X,
  ChevronRight,
  Plus,
  MessageSquare,
  Ellipsis,
  ArrowLeft,
  ArchiveRestore,
  Archive,
  Pencil,
  ArrowUp,
  Folder,
  Cpu,
  Zap,
  Check,
  ShieldCheck,
  Bot,
  RotateCw,
  ArrowUpRight
} from 'lucide-react'

import { chatTurns, waitingSteers } from '../src/chat-work.js'
import { took, speeds, Disclosure, Transcript, ReviewStatus } from './timeline.jsx'

function ToolRow({ tool, group, reason, result, input }) {
  const Icon = toolIcons[group] || toolIcons.proposer
  return (
    <details className="workTool">
      <summary title={reason}>
        <Icon size={15} />
        <strong>{tool}</strong>
        <span>{reason || result}</span>
        <ChevronRight size={14} />
      </summary>
      {reason && <div>{reason}</div>}
      <pre>{input}</pre>
      {result && <div>{result}</div>}
    </details>
  )
}

function Work({ turn, open, thinking, extra, children }) {
  return (
    <details className="chatWork" open={turn.active}>
      <summary>{turn.label}</summary>
      <div className="workLog">
        {children}
        {turn.items.map((item, i) => {
          if (item.status) return <div key={i}>Action · {item.status}</div>
          if (item.point)
            return (
              <div className="workPoint" key={i}>
                {item.point}
              </div>
            )
          if (item.detail)
            return (
              <details key={item.key} open={item.streaming}>
                <summary>{item.streaming ? 'Thinking…' : 'Thinking details'}</summary>
                <div className="workDetail">{item.streaming ? thinking || item.detail : item.detail}</div>
              </details>
            )
          return <ToolRow key={i} {...item} />
        })}
        {/* Mounted straight from the thinking channel until the next snapshot
            refresh carries the same item through workFor. */}
        {extra && (
          <details key={extra.key} open>
            <summary>Thinking…</summary>
            <div className="workDetail">{thinking || extra.detail}</div>
          </details>
        )}
        {turn.events.map((e) => {
          const stats = e.steps.find((s) => s.reply && s.ms !== undefined)
          return (
            <div key={e.id}>
              {stats && (
                <div className="thinkingBox">
                  {[stats.model, took(stats.ms), speeds(stats)].filter(Boolean).join(' · ')}
                </div>
              )}
              <button className="quiet outcome" onClick={() => open({ type: 'trace', id: e.id })}>
                Input #{e.id} · View history <ArrowUpRight />
              </button>
            </div>
          )
        })}
      </div>
    </details>
  )
}

export function Reflection({ report, app }) {
  const { reflection, promptFiles, suggestion, edit, target, issue } = report
  const pending = target && app.pending.find((op) => op.event === target)
  const status = app.reflectionEdits[target]
  return (
    <div className="workLog">
      <div className="workPoint">{reflection}</div>
      {edit && (
        <ToolRow
          tool="edit"
          reason={edit.project + ' / ' + edit.path}
          input={JSON.stringify(edit, null, 2)}
          result={
            issue ||
            (status === 'executed' && edit.project === '@prompts'
              ? 'Applied · Restart Proposer to load this prompt.'
              : status)
          }
        />
      )}
      {pending && <Decision op={pending} app={app} />}
      {suggestion && (
        <ToolRow
          tool={suggestion.name}
          reason={suggestion.file}
          input={suggestion.instruction}
          result="Suggested only · No file changed"
        />
      )}
      <small>Reviewed {promptFiles.join(', ')} against SOUL.md using prompts/reflect.md</small>
    </div>
  )
}

export function Decision({ op, app }) {
  const [busy, set] = useState(false)
  async function decide(approve) {
    set(true)
    await app.run('review', { token: op.token, approve }, (state) => {
      if (state === 'closed') app.notify('Request already closed or replaced. Check the latest chat.')
      if (state === 'blocked') app.notify('Settings changed. Send a new message to continue.')
    })
    set(false)
  }
  const schedule = op.call.tool === 'schedules.create'
  const watched = op.call.tool === 'files.edit'
  return (
    <section className="decision">
      <h2>
        <ShieldCheck />
        {watched
          ? `Edit original watched file · Input #${op.input}`
          : op.wait
            ? 'Pause and resume this chat'
            : schedule
              ? 'Create schedule'
              : op.call.tool}
      </h2>
      <PipeReview pipe={op.pipe} />
      {schedule ? (
        <ScheduleChange op={op} name={app.name} />
      ) : watched ? (
        <>
          <p>Watcher · {op.destination}</p>
          {op.reason && <p>{op.reason}</p>}
          <CallFields call={op.call} />
        </>
      ) : (
        <>
          <p>{op.destination || app.name(op.call.project) + ' / ' + op.file}</p>
          <pre>
            {op.wait || op.external || op.inspection || op.call.tool.startsWith('notify.')
              ? JSON.stringify(op.call, null, 2)
              : op.after}
          </pre>
        </>
      )}
      <footer>
        <button onClick={() => app.open({ type: 'review', op })}>
          Details <ArrowUpRight />
        </button>
        <span className="spacer" />
        <button className="secondary" disabled={busy} onClick={() => decide(false)}>
          Reject
        </button>
        {op.stale ? (
          <p>This request is no longer available for approval.</p>
        ) : (
          <button className="primary" disabled={busy} onClick={() => decide(true)}>
            <Check />
            {busy ? 'Working…' : 'Approve'}
          </button>
        )}
      </footer>
    </section>
  )
}

export function selectedChat({ threads, storage, project, events }) {
  if (typeof project === 'number') {
    const source = events?.find((e) => e.id === project || e.commands.some((c) => c.id === project))
    if (!source) return null
    const name =
      source.topic === 'task.due' ? 'Schedule' : source.topic === 'dream.run' ? 'Dreamer' : 'Proposer'
    return { id: source.id, source, name, title: name + ' chat · #' + source.id }
  }
  if (project === 'archive') return null
  const active = threads.filter((t) => !t.archived)
  return (
    threads.find((t) => t.id === project) ||
    active.find((t) => t.id === sessionStorage.getItem(storage)) ||
    active[0]
  )
}

const recentChatLimit = 6

export function ChatNav({ app, Icon, opening, create }) {
  const { page, go, threads, pending, events } = app
  const active = page === 'Chat'
  const current = active && selectedChat(app)
  const thread = current?.id
  const [expanded, setExpanded] = useState(false)
  const menu = useRef(null)
  useEffect(() => {
    if (!active) setExpanded(false)
  }, [active])
  const { chats, latest } = useMemo(() => {
    const latest = new Map()
    for (const event of events) {
      if (event.topic !== 'chat.received') continue
      const id = event.metadata.thread || 'main'
      latest.set(id, Math.max(event.id, latest.get(id) || 0))
    }
    const chats = threads
      .filter((t) => !t.archived)
      .sort((a, b) => (latest.get(b.id) || 0) - (latest.get(a.id) || 0))
    return { chats, latest }
  }, [threads, events])
  const visible = expanded ? [...chats] : chats.slice(0, recentChatLimit)
  if (current && !current.archived && (!latest.has(thread) || !visible.includes(current))) {
    const index = visible.indexOf(current)
    if (index !== -1) visible.splice(index, 1)
    visible.unshift(current)
  }
  const change = (id) => {
    sessionStorage.setItem(app.storage, id)
    go('Chat', id)
  }
  return (
    <>
      <div className={'chatLinks' + (active ? ' active' : '')}>
        <button className="grow" onClick={() => go('Chat')}>
          <Icon />
          Chat
        </button>
        <button aria-label="New chat" title="New chat" disabled={opening} onClick={create}>
          <Plus />
        </button>
        <button aria-label="Chat options" title="Chat options" popoverTarget="chatOptions">
          <Ellipsis />
        </button>
        <div popover="auto" id="chatOptions" ref={menu}>
          <button
            onClick={() => {
              menu.current.hidePopover()
              go('Chat', 'archive')
            }}
          >
            <Archive />
            Archived chats
          </button>
        </div>
      </div>
      {active && chats.length > 0 && (
        <div className="threadList">
          <div className="threads">
            {visible.map((t) => {
              const count = pending.filter((p) =>
                events.some(
                  (e) =>
                    e.id === (p.input ?? p.event) &&
                    e.topic === 'chat.received' &&
                    (e.metadata.thread || 'main') === t.id
                )
              ).length
              return (
                <button
                  key={t.id}
                  className={thread === t.id ? 'chosen' : ''}
                  onClick={() => !t.source && change(t.id)}
                >
                  <MessageSquare />
                  <span title={t.title}>{t.title}</span>
                  {count > 0 && <b>{count}</b>}
                </button>
              )
            })}
          </div>
          {chats.length > recentChatLimit && (
            <button className="moreChats" aria-expanded={expanded} onClick={() => setExpanded(!expanded)}>
              <ChevronRight />
              {expanded ? 'Show fewer chats' : 'Show more chats'}
            </button>
          )}
        </div>
      )}
    </>
  )
}

function useSourceMessages(app, source) {
  const [trace, setTrace] = useState(null)
  const id = source?.id
  useEffect(() => {
    if (!id) return
    let current = true
    app.run('trace', { id, chat: true }, (result) => {
      if (current) setTrace(result)
    })
    return () => {
      current = false
    }
  }, [id, app.events])
  if (!id || trace?.event.id !== id) return []
  return [...trace.earlier, trace]
    .flatMap((t) => [t, ...t.commands])
    .sort((a, b) => a.event.id - b.event.id)
    .map((t) => {
      const meta = JSON.parse(t.event.metadata)
      return {
        ...t.event,
        trace: t,
        steps: t.steps,
        metadata: { text: meta.ownerCommand, job: meta.job?.title || meta.name },
        work: { ...t.work, items: t.work.items.filter((i) => i.detail), active: t.event.state === 'agent' }
      }
    })
}

// Keep unsent text in this window only. An open editor never loses text
// under the owner's cursor, even if they pause for more than an hour.
const drafts = new Map()
const draftKey = (storage, thread) => JSON.stringify([storage, thread])

export function hasDraft(storage, thread) {
  return drafts.has(draftKey(storage, thread))
}

export function setupDraft(storage, thread) {
  draftStore(draftKey(storage, thread)).fill(
    `Help set me up! I want to figure out what kind of assistant I want you to be for me.

Your entire first message should be “What would you like me to be for you?” Then wait for my answer. Don't suggest roles, list projects from memory or ask me to pick a priority.

Build on my answers, one question at a time. Find out what I'd like you to take off my plate, when to take initiative, when to check with me and how to talk to me. Ask for an example of a time you'd have made my day easier.

Once you understand the role, sum it up in my words and draft concise instructions for SOUL.md for me to review. Update SOUL.md when you think it's relevant.`
  )
}

function draftStore(key) {
  const saved = drafts.get(key)
  if (saved?.expires > Date.now()) return saved.store
  if (saved) drafts.delete(key)
  const listeners = new Set()
  function fill(text) {
    clearTimeout(drafts.get(key)?.timer)
    if (text) {
      const entry = { text, store, expires: Date.now() + 3600000 }
      entry.timer = setTimeout(() => {
        if (!listeners.size && drafts.get(key) === entry) drafts.delete(key)
      }, 3600000)
      drafts.set(key, entry)
    } else drafts.delete(key)
    for (const listener of listeners) listener()
  }
  const store = {
    fill,
    read: () => drafts.get(key)?.text || '',
    subscribe(listener) {
      listeners.add(listener)
      return () => {
        listeners.delete(listener)
        const entry = drafts.get(key)
        if (!listeners.size && entry?.store === store && entry.expires <= Date.now()) drafts.delete(key)
      }
    }
  }
  return store
}

export default function Chat({ app, opening }) {
  const { threads, events, projects, options, run, connections, pending, open, go } = app
  const [editing, edit] = useState(false),
    [working, wait] = useState(null)
  const box = useRef(null)
  const follow = useRef(true)
  const current = selectedChat(app)
  const thread = current?.id
  const archive = !!current?.archived
  const source = current?.source
  const linked = useSourceMessages(app, source)
  const history = source
    ? linked
    : events.filter((e) => e.topic === 'chat.received' && (e.metadata.thread || 'main') === thread).reverse()
  const queued = history.filter((e) => e.state === 'after_yield')
  const messages = history.filter((e) => !queued.includes(e))
  const running = messages.find((e) => e.work.steerable) || messages.find((e) => e.work.active)
  const busy = !!running || queued.length > 0
  const model = activeModels(connections).chat
  const enabled = source ? !!model : options.chat
  const steering = waitingSteers(running)
  const turns = chatTurns(messages)
  const latest = turns.find((t) => t.events.includes(running)) || turns.at(-1)
  const [partial, updatePartial] = useState(null)
  // Streaming text rides its own channel and never waits for a full workspace
  // snapshot. The snapshot mounts the same item on later refreshes.
  useEffect(() => {
    updatePartial(null)
    return window.owner.onThinking((key, text) => updatePartial({ key, text }))
  }, [thread])
  const live = latest?.items.find((item) => item.streaming)
  const streamEvent = partial && messages.find((e) => e.id === Number(partial.key.split('/')[0]))
  const extra =
    !live && streamEvent?.work.active && !streamEvent.work.items.some((i) => i.key === partial.key)
      ? { key: partial.key, detail: partial.text }
      : null
  const thinking = live
    ? partial?.key === live.key && partial.text.length > live.detail.length
      ? partial.text
      : live?.detail
    : extra?.detail
  const key = draftKey(app.storage, thread)
  const store = useMemo(() => draftStore(key), [key])
  const draft = useSyncExternalStore(store.subscribe, store.read)
  const fill = store.fill
  const update = (values) =>
    run('thread', { ...current, archived: archive, ...values }, () => {
      edit(false)
      if (values.archived === true) go('Chat')
      if (values.archived === false) {
        sessionStorage.setItem(app.storage, thread)
        go('Chat', thread)
      }
    })
  useEffect(() => {
    edit(false)
    follow.current = true
  }, [thread])
  useEffect(() => {
    if (box.current && follow.current) box.current.scrollTop = box.current.scrollHeight
  }, [
    thread,
    messages.length,
    working,
    latest?.active,
    latest?.items.length,
    latest?.events.at(-1)?.steps.length,
    thinking,
    queued.length
  ])
  const count = messages.filter((e) => e.metadata.text).length
  const lastOwner = messages.findLast((e) => e.metadata.text)
  const usage = messages.flatMap((e) => e.steps).findLast((s) => s.in || s.out)
  const input = useRef(null)
  const insert = (prefix) => {
    fill(prefix + draft)
    input.current?.focus()
  }
  async function send(text, steer = false) {
    if (!text.trim() || !enabled || working || opening) return
    follow.current = true
    wait({ thread })
    const command = steer ? 'steer' : source ? 'proposerCommand' : 'chat'
    const data = steer
      ? { id: running.id, text }
      : source
        ? { id: source.id, text, afterYield: busy }
        : { thread, text, afterYield: busy }
    const sent = drafts.get(key)
    await run(command, data, () => {
      if (sent && drafts.get(key) === sent) fill('')
    })
    wait(null)
  }
  if (app.project === 'archive') {
    const archived = threads.filter((t) => t.archived)
    return (
      <article>
        <div className="heading">
          <div>
            <h1>Archived chats</h1>
            <p>
              {options.conversationDays
                ? `Chats are deleted after ${options.conversationDays} days of inactivity once all actions are resolved.`
                : 'Automatic chat deletion is off.'}
            </p>
          </div>
          <button className="secondary" onClick={() => go('Chat')}>
            <ArrowLeft />
            Back to chats
          </button>
        </div>
        {archived.length ? (
          <section className="panel archiveList">
            {archived.map((t) => (
              <button className="row" key={t.id} onClick={() => go('Chat', t.id)}>
                <MessageSquare />
                <strong>{t.title}</strong>
              </button>
            ))}
          </section>
        ) : (
          <div className="empty">No archived chats.</div>
        )}
      </article>
    )
  }
  return (
    <>
      {!thread ? (
        <div className="empty">No active chats. Select + beside Chat to start one.</div>
      ) : (
        <section className="conversation">
          <header>
            {archive && (
              <button onClick={() => go('Chat', 'archive')}>
                <ArrowLeft />
                Archived chats
              </button>
            )}
            <div className="grow">
              {editing ? (
                <form
                  className="inline"
                  onSubmit={(e) => {
                    e.preventDefault()
                    update({ title: e.currentTarget.elements.title.value })
                  }}
                >
                  <input autoFocus required maxLength={100} name="title" defaultValue={current.title} />
                  <button>Save</button>
                </form>
              ) : (
                <strong>{current.title}</strong>
              )}
              <sub>
                {messages.length
                  ? count + (count === 1 ? ' message' : ' messages') + ' from you'
                  : 'Personal assistant'}
              </sub>
            </div>
            {usage && (
              <span className="usage" title="Last reported model usage">
                {usage.in ?? '–'} in · {usage.out ?? '–'} out
              </span>
            )}
            {!source && (
              <>
                {' '}
                <button title="Rename chat" aria-label="Rename chat" onClick={() => edit(!editing)}>
                  <Pencil />
                </button>
                <button
                  aria-label={archive ? 'Restore chat' : 'Archive chat'}
                  title={archive ? 'Restore chat' : 'Archive chat'}
                  onClick={() => update({ archived: !archive })}
                >
                  {archive ? <ArchiveRestore /> : <Archive />}
                </button>
              </>
            )}
          </header>
          {source && (
            <button className="sourceBar" onClick={() => open({ type: 'trace', id: source.id })}>
              View input #{source.id} <ArrowUpRight />
            </button>
          )}
          <div
            ref={box}
            className="messages"
            onScroll={({ currentTarget }) => {
              follow.current =
                currentTarget.scrollHeight - currentTarget.scrollTop - currentTarget.clientHeight < 48
            }}
          >
            {!source && !messages.length && !working && (
              <div className="welcome">
                <Bot />
                <h2>What can I help with?</h2>
                <p>Ask about your projects or propose a change.</p>
                <footer>
                  {['tasks', 'projects', 'tools', 'approvals'].map((cmd) => (
                    <button key={cmd} className="secondary" onClick={() => fill(cmd)}>
                      {cmd}
                    </button>
                  ))}
                </footer>
              </div>
            )}
            {turns.map((turn) => {
              const first = turn.events[0]
              const e = turn.events.at(-1)
              const reply =
                e.steps.find((s) => s.actor === (source ? 'proposer' : 'pa') && s.reply)?.reply ||
                (source &&
                  !e.trace.operations.length &&
                  e.steps.findLast((s) => s.decision === 'no_action_needed')?.reason)
              const ops = pending.filter(
                (o) =>
                  o.event === e.id ||
                  (!source && o.input === e.id) ||
                  e.trace?.children.some((c) => c.topic === 'proposal.requested' && c.id === o.event)
              )
              return (
                <div key={first.id}>
                  {first === lastOwner && messages[0] !== first && (
                    <div className="turnDivider">Your last message</div>
                  )}
                  {first.metadata.text && <div className="bubble me">{first.metadata.text}</div>}
                  {source && !e.parent && e.metadata.job && (
                    <div className="bubble me">
                      {e.metadata.job}
                      <small>
                        {' '}
                        #{e.id} · {e.created}
                      </small>
                    </div>
                  )}
                  {turn.events.flatMap((event) =>
                    event.steps
                      .filter((s) => s.actor === 'owner' && s.steer)
                      .slice(0, event.work.pendingSteers ? -event.work.pendingSteers : undefined)
                      .map((s, i) => (
                        <div className="bubble me" key={event.id + '-' + i}>
                          <small>Steering · </small>
                          {s.steer}
                        </div>
                      ))
                  )}
                  <Work
                    turn={turn}
                    open={open}
                    thinking={turn === latest ? thinking : null}
                    extra={extra && turn.events.includes(streamEvent) ? extra : null}
                  >
                    {e.trace && (
                      <div className="transcript">
                        <Transcript
                          trace={e.trace}
                          app={app}
                          name={current.name}
                          fileKey={e.trace.fileKey}
                          retry={() => run('retryReview', { id: e.id })}
                        />
                      </div>
                    )}
                  </Work>
                  {turn.events.flatMap((event) =>
                    event.steps
                      .filter((s) => s.actor === 'reflection')
                      .map((report) => (
                        <details key={event.id} className="chatWork selfReflection">
                          <summary>Self Reflection</summary>
                          {report.patterns && (
                            <p>
                              Across {report.patterns.reviews} recent runs · {report.patterns.invalidCalls}{' '}
                              invalid calls · {report.patterns.repeatedActions} repeats ·{' '}
                              {report.patterns.recovered} recoveries · {report.patterns.conflicts} conflicts ·{' '}
                              {report.patterns.exhausted} turn limits
                            </p>
                          )}
                          <Reflection report={report} app={app} />
                        </details>
                      ))
                  )}
                  {e.trace && <ReviewStatus trace={e.trace} />}
                  {e.trace?.disclosures.map((item) => (
                    <Disclosure
                      key={item.token}
                      item={item}
                      decide={(token, approve) => run('disclose', { id: e.id, token, approve })}
                    />
                  ))}
                  {turn.events.flatMap((event) =>
                    event.steps
                      .filter((s) => s.progress)
                      .map((s, index) => (
                        <details className="chatWork" key={event.id + '-progress-' + index}>
                          <summary>Progress · {s.progress.objective}</summary>
                          {Object.entries(s.progress)
                            .filter(([, items]) => Array.isArray(items) && items.length)
                            .map(([field, items]) => (
                              <div key={field}>
                                <strong>{field[0].toUpperCase() + field.slice(1)}</strong>
                                <ul>
                                  {items.map((item, i) => (
                                    <li key={i}>{item}</li>
                                  ))}
                                </ul>
                              </div>
                            ))}
                        </details>
                      ))
                  )}
                  {e.state === 'waiting_event' && (
                    <div className="outcome">
                      Waiting · {e.steps.findLast((s) => s.tool === 'wait_for_event')?.outcome}. Send a new
                      message to supersede this wait.
                    </div>
                  )}
                  {e.state === 'waiting_approval' && (
                    <div className="outcome">Waiting for the earlier approval in this chat.</div>
                  )}
                  {reply && <div className="bubble">{reply}</div>}
                  {e.trace?.operations
                    .filter((op) => op.state !== 'pending')
                    .map((op) => (
                      <div className="outcome" key={op.token}>
                        {op.call.tool} · {op.state}
                      </div>
                    ))}
                  {ops.length
                    ? ops.map((op) => <Decision key={op.token} op={op} app={app} />)
                    : !source &&
                      !reply &&
                      !turn.active && (
                        <button className="quiet outcome" onClick={() => open({ type: 'trace', id: e.id })}>
                          {e.state === 'disclosure' ? 'Review disclosure' : e.action || 'View history'}{' '}
                          <ArrowUpRight />
                        </button>
                      )}
                  {!archive && e.canRetryChat && (
                    <button
                      className="secondary"
                      disabled={opening || !!working || !options.chat || !model}
                      title={model ? 'Retry this message with current settings' : 'Enable a chat model first'}
                      onClick={async () => {
                        await run('retryChat', { id: e.id })
                      }}
                    >
                      <RotateCw /> Continue
                    </button>
                  )}
                </div>
              )
            })}
            {working?.thread === thread && !busy && <p>Working…</p>}
          </div>
          {!archive && (
            <div className="composer">
              {(steering.length > 0 || queued.length > 0) && (
                <div className="chatQueue">
                  {[
                    ['Steering', steering],
                    ['After yield', queued.map((e) => ({ id: e.id, text: e.metadata.text }))]
                  ].map(
                    ([label, rows]) =>
                      rows.length > 0 && (
                        <div key={label}>
                          <strong>
                            {label} · {rows.length}
                          </strong>
                          {rows.map(({ id, steerId, text }, i) => (
                            <div className="waitingMessage" key={steerId || id}>
                              <span>
                                {i + 1}. {text}
                              </span>
                              <button
                                type="button"
                                title="Cancel message"
                                aria-label={'Cancel ' + label + ' message ' + (i + 1)}
                                onClick={() => run('cancelQueued', { id, steerId })}
                              >
                                <X size={14} />
                              </button>
                            </div>
                          ))}
                        </div>
                      )
                  )}
                </div>
              )}
              <form
                className="writeBox"
                onSubmit={(e) => {
                  e.preventDefault()
                  send(draft)
                }}
              >
                <textarea
                  ref={input}
                  aria-label="Message"
                  value={draft}
                  disabled={opening || !enabled}
                  onChange={(e) => fill(e.target.value)}
                  maxLength={8000}
                  placeholder={
                    source
                      ? enabled
                        ? 'Message ' + current.name + '…'
                        : 'Enable a regular model in Settings'
                      : options.chat
                        ? 'Message your PA…   Shift + Enter for a new line'
                        : 'Chat disabled in Settings'
                  }
                  onKeyDown={(e) => {
                    if (e.key === 'Enter' && !e.shiftKey && !e.nativeEvent.isComposing) {
                      e.preventDefault()
                      send(draft, running?.work.steerable && (e.metaKey || e.ctrlKey))
                    }
                  }}
                />
                <footer>
                  {!source && (
                    <>
                      {options['schedules.create'] !== 'off' && (
                        <button type="button" onClick={() => insert('schedule 09:00 ')}>
                          <Zap /> Schedule
                        </button>
                      )}
                      <button type="button" onClick={() => insert('task ')}>
                        <Plus /> Task
                      </button>
                      <button type="button" onClick={() => insert('note ')}>
                        <Plus /> Note
                      </button>
                    </>
                  )}
                  <span className="spacer" />
                  {running?.work.steerable && (
                    <button
                      type="button"
                      title="Revise this turn before its next call (⌘/Ctrl + Enter)"
                      disabled={!draft.trim() || !!working || !enabled}
                      onClick={() => send(draft, true)}
                    >
                      Steer
                    </button>
                  )}
                  <button
                    className="send"
                    aria-label={busy ? 'After yield' : 'Send'}
                    title={busy ? 'Send after the current turn' : 'Send'}
                    disabled={!draft.trim() || !!working || !enabled}
                  >
                    <ArrowUp />
                    <span>{busy ? 'After yield' : 'Send'}</span>
                  </button>
                </footer>
              </form>
              <footer>
                {!source && (
                  <>
                    <Folder />
                    <select
                      disabled={opening}
                      aria-label="Default chat project"
                      value={current.project}
                      onChange={(e) => update({ project: e.target.value })}
                    >
                      <option value="">Default · {app.name(options.fallback)}</option>
                      {projects.map((p) => (
                        <option key={p.id} value={p.id}>
                          {p.name}
                        </option>
                      ))}
                    </select>
                  </>
                )}
                <div className="spacer" />
                <Cpu />
                <span className="modelName">{model?.name || 'Local commands'}</span>
                <ShieldCheck />
                {model ? 'Workspace access' : 'On device'}
              </footer>
            </div>
          )}
        </section>
      )}
    </>
  )
}
