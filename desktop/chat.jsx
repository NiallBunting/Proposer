import { activeModels } from '../src/models.js'
import { createPortal } from 'react-dom'
import React, { useEffect, useState, useRef } from 'react'
import {
  Plus,
  MessageSquare,
  Archive,
  Pencil,
  ArrowUp,
  Folder,
  Cpu,
  Zap,
  Check,
  ShieldCheck,
  Bot,
  Clock3,
  ArrowUpRight
} from 'lucide-react'

import Timeline from './timeline.jsx'

export function Decision({ op, app }) {
  const [busy, set] = useState(false)
  async function decide(approve) {
    set(true)
    await app.run('review', { token: op.token, approve })
    set(false)
  }
  return (
    <section className="decision">
      <h2>
        <ShieldCheck />
        {op.call.tool}
      </h2>
      <p>{op.destination || app.name(op.call.project) + ' / ' + op.file}</p>
      <pre>{op.external || op.inspection ? JSON.stringify(op.call, null, 2) : op.after}</pre>
      <footer>
        <button onClick={() => app.open({ type: 'review', op })}>
          Details <ArrowUpRight />
        </button>
        <span className="spacer" />
        <button className="secondary" disabled={busy} onClick={() => decide(false)}>
          Reject
        </button>
        {op.stale && op.call.job ? (
          <p>Reject this outdated plan and run the job again.</p>
        ) : op.stale ? (
          <button className="primary" onClick={() => app.run('refreshProposal', { token: op.token })}>
            Refresh changed file
          </button>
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

export default function Chat({ app, sidebar }) {
  const { threads, events, projects, options, run, connections, pending, open } = app
  const [opening, starting] = useState(false)
  const [id, select] = useState(() => sessionStorage.getItem(app.storage) || 'main'),
    [archive, show] = useState(false),
    [editing, edit] = useState(false),
    [drafts, setDrafts] = useState({}),
    [working, wait] = useState(null)
  const box = useRef(null)
  const chats = threads.filter((t) => !!t.archived === archive)
  const current = chats.find((t) => t.id === id) || chats[0]
  const thread = current?.id
  const messages = events
    .filter((e) => e.topic === 'chat.received' && (e.metadata.thread || 'main') === thread)
    .reverse()
  const model = activeModels(connections).chat
  const draft = drafts[thread] || ''
  const fill = (text) => setDrafts((v) => ({ ...v, [thread]: text }))
  const change = (next) => {
    sessionStorage.setItem(app.storage, next || 'main')
    select(next)
    edit(false)
  }
  const update = (values) =>
    run('thread', { ...current, archived: !!current.archived, ...values }, () => edit(false))
  useEffect(() => {
    if (box.current) box.current.scrollTop = box.current.scrollHeight
  }, [thread, messages.length, working])
  const count = messages.filter((e) => e.metadata.text).length
  const lastOwner = messages.findLast((e) => e.metadata.text)
  const usage = messages.flatMap((e) => e.steps).findLast((s) => s.in || s.out)
  const input = useRef(null)
  const insert = (prefix) => {
    fill(prefix + draft)
    input.current?.focus()
  }
  async function send(text) {
    if (!text.trim() || working || opening) return
    wait({ thread, text, last: messages.at(-1)?.id ?? 0 })
    await run('chat', { text, thread }, () => fill(''))
    wait(null)
  }
  return (
    <>
      {sidebar &&
        createPortal(
          <div className="threadList">
            <button
              disabled={opening}
              onClick={async () => {
                starting(true)
                await run('thread', { title: 'New chat' }, (newId) => {
                  show(false)
                  change(newId)
                })
                starting(false)
              }}
            >
              <Plus />
              New chat
            </button>
            <div className="threads">
              {chats.map((t) => {
                const count = pending.filter((p) =>
                  events.some(
                    (e) =>
                      e.id === p.event &&
                      e.topic === 'chat.received' &&
                      (e.metadata.thread || 'main') === t.id
                  )
                ).length
                return (
                  <button key={t.id} className={thread === t.id ? 'chosen' : ''} onClick={() => change(t.id)}>
                    <MessageSquare />
                    <span>{t.title}</span>
                    {count > 0 && <b>{count}</b>}
                  </button>
                )
              })}
            </div>
            <button
              onClick={() => {
                show(!archive)
                change(null)
              }}
            >
              <Archive />
              {archive ? 'Active chats' : 'Archived chats'}
            </button>
          </div>,
          sidebar
        )}
      {!thread ? (
        <div className="empty">No {archive ? 'archived' : 'active'} chats.</div>
      ) : (
        <section className="conversation">
          <header>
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
            <button title="Rename chat" aria-label="Rename chat" onClick={() => edit(!editing)}>
              <Pencil />
            </button>
            <button
              aria-label={archive ? 'Restore chat' : 'Archive chat'}
              title={archive ? 'Restore chat' : 'Archive chat'}
              onClick={() => update({ archived: !archive })}
            >
              <Archive />
            </button>
          </header>
          <div ref={box} className="messages">
            {!messages.length && !working && (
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
            {messages.map((e) => {
              const op = pending.find((o) => o.event === e.id)
              return (
                <div key={e.id}>
                  {e === lastOwner && messages[0] !== e && (
                    <div className="turnDivider">Your last message</div>
                  )}
                  {e.metadata.text && <div className="bubble me">{e.metadata.text}</div>}
                  <Timeline trace={e} compact pending={!!op} />
                  {op ? (
                    <Decision op={op} app={app} />
                  ) : (
                    <button className="quiet outcome" onClick={() => open({ type: 'trace', id: e.id })}>
                      {e.action === 'executed' ? <Check /> : <Clock3 />}
                      Input #{e.id} ·{' '}
                      {e.state === 'disclosure' ? 'Review disclosure' : e.action || 'View history'}{' '}
                      <ArrowUpRight />
                    </button>
                  )}
                </div>
              )
            })}
            {working?.thread === thread && (
              <>
                {!messages.some((e) => e.id > working.last && e.metadata.text === working.text) && (
                  <div className="bubble me">{working.text}</div>
                )}
                <p>Working…</p>
              </>
            )}
          </div>
          {!archive && (
            <div className="composer">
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
                  disabled={opening || !options.chat || !!working}
                  onChange={(e) => fill(e.target.value)}
                  maxLength={8000}
                  placeholder={
                    options.chat
                      ? 'Message your PA…   Shift + Enter for a new line'
                      : 'Chat disabled in Settings'
                  }
                  onKeyDown={(e) => {
                    if (e.key === 'Enter' && !e.shiftKey && !e.nativeEvent.isComposing) {
                      e.preventDefault()
                      send(draft)
                    }
                  }}
                />
                <footer>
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
                  <span className="spacer" />
                  <button
                    className="send"
                    aria-label="Send"
                    title="Send"
                    disabled={!draft.trim() || !!working || !options.chat}
                  >
                    <ArrowUp />
                    <span>Send</span>
                  </button>
                </footer>
              </form>
              <footer>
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
