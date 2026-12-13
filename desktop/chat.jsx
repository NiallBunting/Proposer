import { activeModels } from '../src/models.js'
import { createPortal } from 'react-dom'
import React, { useEffect, useState, useRef } from 'react'
import {
  Plus,
  MessageSquare,
  Archive,
  Pencil,
  Send,
  Check,
  ShieldCheck,
  Wrench,
  Bot,
  Clock3,
  ArrowUpRight
} from 'lucide-react'
import { Output, types } from './settings.jsx'

function Decision({ op, app }) {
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
      <pre>{op.external ? JSON.stringify(op.call, null, 2) : op.after}</pre>
      <footer>
        <button onClick={() => app.open({ type: 'review', op })}>
          Details <ArrowUpRight />
        </button>
        <span className="spacer" />
        <button className="secondary" disabled={busy} onClick={() => decide(false)}>
          Reject
        </button>
        {op.stale ? (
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
    [working, wait] = useState(null),
    [tool, choose] = useState('')
  const box = useRef(null)
  const chats = threads.filter((t) => !!t.archived === archive)
  const current = chats.find((t) => t.id === id) || chats[0]
  const thread = current?.id
  const messages = events
    .filter((e) => e.topic === 'chat.received' && (e.metadata.thread || 'main') === thread)
    .reverse()
  const model = activeModels(connections).chat
  const choices = connections.flatMap((c) =>
    Object.entries(types[c.type].outputs)
      .filter(([key]) => ['allow', 'ask'].includes(c[key]) && (c.type !== 'mail' || c.smtp))
      .map(([key, label]) => ({ c, key, label, id: c.id + key }))
  )
  const action = choices.find((v) => v.id === tool)
  const draft = drafts[thread] || ''
  const fill = (text) => setDrafts((v) => ({ ...v, [thread]: text }))
  const change = (next) => {
    sessionStorage.setItem(app.storage, next || 'main')
    select(next)
    edit(false)
    choose('')
  }
  const update = (values) =>
    run('thread', { ...current, archived: !!current.archived, ...values }, () => edit(false))
  useEffect(() => {
    if (box.current) box.current.scrollTop = box.current.scrollHeight
  }, [thread, messages.length, working])
  async function send(text) {
    if (!text.trim() || working || opening) return
    wait({ thread, text })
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
                {model
                  ? model.name + (model.workspace ? ' · Workspace access' : ' · Single message')
                  : 'Personal assistant · Local commands'}
              </sub>
            </div>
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
                  {e.metadata.text && <div className="bubble me">{e.metadata.text}</div>}
                  {e.steps
                    .filter((s) => s.reply)
                    .map((s, i) => (
                      <div key={i} className="bubble">
                        {s.reply}
                      </div>
                    ))}
                  {op ? (
                    <Decision op={op} app={app} />
                  ) : (
                    e.action && (
                      <button className="quiet outcome" onClick={() => open({ type: 'trace', id: e.id })}>
                        {e.action === 'executed' ? <Check /> : <Clock3 />}
                        {e.steps.find((s) => s.selected)?.selected.tool} · {e.action} <ArrowUpRight />
                      </button>
                    )
                  )}
                </div>
              )
            })}
            {working?.thread === thread && (
              <>
                <div className="bubble me">{working.text}</div>
                <p>Working…</p>
              </>
            )}
          </div>
          {!archive && (
            <div className="composer">
              {action && (
                <div className="toolbox">
                  <Output
                    key={thread + tool}
                    c={action.c}
                    tool={action.key}
                    notify={app.notify}
                    run={(cmd, data, ok) =>
                      run(cmd, { ...data, thread }, (s) => {
                        ok(s)
                        choose('')
                      })
                    }
                  />
                </div>
              )}
              <form
                className="inline"
                onSubmit={(e) => {
                  e.preventDefault()
                  send(draft)
                }}
              >
                <textarea
                  aria-label="Message"
                  value={draft}
                  disabled={opening || !options.chat || !!working}
                  onChange={(e) => fill(e.target.value)}
                  maxLength={8000}
                  placeholder={options.chat ? 'Message your PA…' : 'Chat disabled in Settings'}
                  onKeyDown={(e) => {
                    if (e.key === 'Enter' && !e.shiftKey && !e.nativeEvent.isComposing) {
                      e.preventDefault()
                      send(draft)
                    }
                  }}
                />
                <button
                  className="primary"
                  aria-label="Send"
                  disabled={!draft.trim() || !!working || !options.chat}
                >
                  <Send />
                  Send
                </button>
              </form>
              <footer>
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
                {choices.length > 0 && options.chat && (
                  <>
                    <Wrench />
                    <select aria-label="Use tool" value={tool} onChange={(e) => choose(e.target.value)}>
                      <option value="">Use tool</option>
                      {choices.map((v) => (
                        <option key={v.id} value={v.id}>
                          {v.c.name} · {v.label}
                        </option>
                      ))}
                    </select>
                  </>
                )}
                <div className="spacer" />
                {options['schedules.create'] !== 'off' && (
                  <button className="quiet" onClick={() => fill('schedule 09:00 ')}>
                    + Schedule
                  </button>
                )}
                <button className="quiet" onClick={() => fill('task ')}>
                  + Task
                </button>
                <button className="quiet" onClick={() => fill('note ')}>
                  + Note
                </button>
              </footer>
            </div>
          )}
        </section>
      )}
    </>
  )
}
