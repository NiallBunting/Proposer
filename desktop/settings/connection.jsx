import React, { useState } from 'react'
import { Brain, Check, Plug, RefreshCw, Trash2 } from 'lucide-react'
import { plugins, available, hasTrigger } from '../../src/plugins.js'
import { toolIcons } from '../tool-icons.js'
import { Switch, Row, Tabs, Waiting, outputAccess } from './controls.jsx'

export function connectionAccess(options, draft, tool) {
  if (!draft.enabled) return 'Connection disabled'
  if (draft[tool] === 'off') return 'Off'
  if (tool === 'email.send' && !draft.smtp) return 'Set SMTP server and sender address in General'
  if (!available(draft, tool)) return 'Requires saved API key'
  return outputAccess(options, tool)
}

export const types = {
  mail: {
    name: 'Email',
    icon: toolIcons.mail,
    outputs: { 'email.send': 'Send email' },
    schema:
      'Event time, mailbox context, optional sender pseudonym and a validated hint. Subject and body stay in quarantine.'
  },
  watcher: {
    name: 'File / Folder Watcher',
    icon: toolIcons.watcher,
    outputs: {
      'files.edit': 'Edit original watched file (current input only)',
      'files.create': 'Create text file',
      'folders.create': 'Create folder'
    },
    schema:
      'Added, changed or removed up to four levels deep · Item identity is hashed. The reader receives the path, diff and full UTF-8 text up to 256 KiB. A native folder watch accelerates detection; polling remains the baseline. Detected changes wait a configurable quiet period before processing.'
  },
  ...Object.fromEntries(
    Object.entries(plugins).map(([type, p]) => [
      type,
      {
        ...p,
        icon: toolIcons[type] || Plug,
        outputs: Object.fromEntries(Object.entries(p.tools).map(([name, t]) => [name, t.label]))
      }
    ])
  ),
  model: { name: 'Model', icon: Brain, outputs: {} }
}
const defaults = {
  mail: { host: '', port: 993, user: '', mailbox: 'INBOX', smtp: '', smtpPort: 465, from: '' },
  ...Object.fromEntries(
    Object.entries(plugins).map(([type, p]) => [
      type,
      Object.fromEntries(
        Object.entries(p.fields).map(([key, field]) => [key, Object.keys(field.choices ?? {})[0] ?? ''])
      )
    ])
  ),
  watcher: { path: '' },
  model: { provider: 'regular', url: 'http://127.0.0.1:11434/v1', model: '' }
}
export function blank(type) {
  return {
    type,
    name: types[type].name,
    description: '',
    enabled: false,
    project: '',
    ...defaults[type],
    ...Object.fromEntries(Object.keys(types[type].outputs).map((k) => [k, 'ask']))
  }
}

export default function Connection({ original, app, choose }) {
  const { projects, run, connectionBase, status, notify } = app
  const [draft, set] = useState(original),
    [password, key] = useState(''),
    [tab, page] = useState('General'),
    [busy, wait] = useState(false),
    [backfillCount, setCount] = useState('25')
  const { type, id } = draft,
    spec = types[type],
    model = type === 'model',
    feed = type === 'calendar' && draft.kind === 'ical',
    reader = ['reader', 'reader-jev'].includes(draft.provider),
    jev = ['jev', 'reader-jev'].includes(draft.provider)
  const changed = !!password || !id || JSON.stringify(draft) !== JSON.stringify(original)
  const update = (name, value) => set((prev) => ({ ...prev, [name]: value }))
  const field = (name, label, placeholder = '', kind = 'text') => (
    <label>
      {label}
      <input
        type={kind}
        placeholder={placeholder}
        value={draft[name] ?? ''}
        onChange={(e) => update(name, kind === 'number' ? Number(e.target.value) : e.target.value)}
      />
    </label>
  )
  const toggle = (name, label, desc) => (
    <Row title={label} desc={desc}>
      <Switch label={label} on={!!draft[name]} change={(v) => update(name, v)} />
    </Row>
  )
  const save = async (remove = false) => {
    if (remove && !confirm('Remove this connection? Its event history will remain.')) return
    wait(true)
    await run('configure', { value: draft, base: connectionBase, password, remove }, (newId) => {
      key('')
      notify(remove ? 'Connection removed' : 'Connection saved')
      choose(remove ? type : newId)
    })
    wait(false)
  }
  const sync = async (action) => {
    wait(true)
    await run('sync', { id, action }, notify)
    wait(false)
  }
  const backfill = async () => {
    wait(true)
    await run('backfill', { id, count: backfillCount }, notify)
    wait(false)
  }
  const last = status.find((s) => s.id === id)
  return (
    <div className="stack">
      <header>
        <h2>
          <spec.icon />
          {id ? original.name : jev ? 'Add Jev model' : type === 'mail' ? 'Add mailbox' : 'Add ' + spec.name}
        </h2>
        {id && (
          <button onClick={() => save(true)} aria-label="Remove connection">
            <Trash2 />
          </button>
        )}
      </header>
      {app.sample && (
        <p className="result">Sample workspace · enabled connections and outputs still use real services.</p>
      )}
      {!model && (
        <Tabs
          tab={tab}
          set={page}
          pages={[
            'General',
            ...(!plugins[type] || spec.trigger ? ['Triggers'] : []),
            ...(Object.keys(spec.outputs).length ? ['Tools'] : [])
          ]}
        />
      )}
      {tab === 'General' && (
        <section className="panel">
          {toggle(
            'enabled',
            model
              ? 'Enable model'
              : spec.trigger?.field
                ? 'Enable ' + spec.name.toLowerCase()
                : 'Enable live input',
            model
              ? reader
                ? 'Use this existing reader connection for raw input.'
                : jev
                  ? 'Use Jev for choices, scores, probabilities and task review.'
                  : 'Use separate chats for the reader, proposer and PA.'
              : spec.trigger?.field
                ? spec.schema
                : 'Start with a baseline, then process new changes while this workspace is active.'
          )}
          <div className="toolform stack">
            {field('name', 'Display name')}
            {!model && (
              <label>
                Context for proposer
                <textarea
                  placeholder="What belongs in this inbox or source?"
                  maxLength={500}
                  value={draft.description}
                  onChange={(e) => update('description', e.target.value)}
                />
              </label>
            )}
            {type === 'mail' && (
              <>
                <h3>Incoming · IMAP over TLS</h3>
                <div className="pair">
                  {field('host', 'Server', 'imap.example.com')}
                  {field('port', 'Port', '', 'number')}
                </div>
                <div className="pair">
                  {field('user', 'Username', 'you@example.com')}
                  {field('mailbox', 'Folder')}
                </div>
                <h3>Outgoing · optional SMTP</h3>
                <p>Uses the same username and password. Use port 465 for TLS or 587 for STARTTLS.</p>
                <div className="pair">
                  {field('smtp', 'SMTP server', 'smtp.example.com')}
                  {field('smtpPort', 'Port', '', 'number')}
                </div>
                {field('from', 'Sender address', 'you@example.com')}
              </>
            )}
            {type === 'watcher' && (
              <>
                <div className="inline">
                  <div className="grow">{field('path', 'File or folder path')}</div>
                  <button
                    className="secondary"
                    onClick={() =>
                      run('browse', {}, (p) => {
                        if (p) update('path', p)
                      })
                    }
                  >
                    Browse
                  </button>
                </div>
                <p>
                  Select an existing folder to enable create-only outputs. Single files support input only.
                </p>
              </>
            )}
            {Object.entries(spec.fields ?? {}).map(([name, setting]) => (
              <React.Fragment key={name}>
                {setting.choices ? (
                  <label>
                    {setting.label}
                    <select
                      value={draft[name] ?? Object.keys(setting.choices)[0]}
                      onChange={(e) => update(name, e.target.value)}
                    >
                      {Object.entries(setting.choices).map(([value, label]) => (
                        <option key={value} value={value}>
                          {label}
                        </option>
                      ))}
                    </select>
                  </label>
                ) : feed && name === 'user' ? null : feed && name === 'url' ? (
                  field('url', 'Feed link', 'https://example.com/calendar.ics')
                ) : (
                  field(name, setting.label, setting.placeholder)
                )}
              </React.Fragment>
            ))}
            {feed && <p>Feed links are read-only and need no account.</p>}
            {model && (
              <>
                {field(
                  'url',
                  jev ? 'Jev System One API base URL' : 'OpenAI-compatible API base URL',
                  'https://example.com/v1'
                )}
                {field('model', 'Model ID')}
              </>
            )}
            {type !== 'watcher' && !feed && (
              <label>
                {model ? 'API key (optional)' : spec.credential || 'App password'}
                <input
                  type="password"
                  autoComplete="new-password"
                  placeholder={
                    draft.credential ? 'Encrypted · leave blank to retain' : 'Stored using OS encryption'
                  }
                  value={password}
                  onChange={(e) => key(e.target.value)}
                />
              </label>
            )}
          </div>
          {model && (
            <p>
              Reader chats receive raw inputs, including watched text and diffs. Only use a provider you
              trust.
              {!jev && !reader && ' PA chat and Proposer share the file permissions in Settings → Workspace.'}
            </p>
          )}
        </section>
      )}
      {tab === 'Triggers' && (
        <section className="panel">
          {spec.trigger && <h3>{spec.trigger.label}</h3>}
          <p>{spec.schema}</p>
          {spec.trigger?.field && (
            <div className="toolform stack">
              {field(
                spec.trigger.field,
                spec.fields[spec.trigger.field].label,
                spec.fields[spec.trigger.field].placeholder
              )}
            </div>
          )}
          {toggle(
            'enabled',
            spec.trigger?.field ? 'Enable ' + spec.name.toLowerCase() : 'Live input',
            spec.trigger?.field
              ? 'Enables tools and any configured page watch.'
              : type === 'mail'
                ? 'Read-only IMAP. IDLE pushes arrivals between polls.'
                : 'Check this connection for changes. The first check records the current state.'
          )}
          {type === 'watcher' &&
            toggle(
              'trustFileNames',
              'Trust file names',
              'Show file changes with their real relative path instead of a hashed identifier. Off keeps paths private.'
            )}
          <div className="stack toolform">
            <label>
              Route review tasks to
              <select value={draft.project} onChange={(e) => update('project', e.target.value)}>
                <option value="">Automatic · match project or default</option>
                {projects.map((p) => (
                  <option value={p.id} key={p.id}>
                    {p.name}
                  </option>
                ))}
              </select>
            </label>
            <p>The reader is always active. Project task permissions still apply.</p>
          </div>
          {['mail', 'calendar', 'watcher'].includes(type) && <h3>One-time triggers</h3>}
          {['mail', 'calendar', 'watcher'].includes(type) && (
            <div className="stack toolform">
              {type === 'mail' && (
                <button
                  className="secondary"
                  disabled={changed || busy || !draft.enabled}
                  onClick={() => sync('latest')}
                >
                  Read latest message once · always ask
                </button>
              )}
              <p>
                Import history into the searchable record without reviewing it. Nothing is sent and no file is
                changed.
              </p>
              {type === 'mail' && (
                <label>
                  Messages
                  <input
                    type="number"
                    min="1"
                    max="100"
                    step="1"
                    value={backfillCount}
                    onChange={(e) => setCount(e.target.value)}
                  />
                </label>
              )}
              <button className="secondary" disabled={!id || busy || !draft.enabled} onClick={backfill}>
                {type === 'mail'
                  ? 'Read history'
                  : type === 'calendar'
                    ? 'Backfill all events'
                    : 'Backfill all files'}
              </button>
            </div>
          )}
        </section>
      )}
      {tab === 'Tools' && (
        <section className="panel">
          <p>
            Readers have no output access. Access includes follow-ups. Ask creates an approval request, Allow
            runs the call straight away and Off removes the tool from the agent.
          </p>
          <div className="stack toolform">
            {Object.entries(spec.outputs)
              .filter(([tool]) => !feed || tool !== 'calendar.create')
              .map(([tool, label]) => (
                <label key={tool}>
                  {label}
                <small>{connectionAccess(app.options, draft, tool)}</small>
                <select value={draft[tool] || 'ask'} onChange={(e) => update(tool, e.target.value)}>
                    <option value="ask">Ask</option>
                    {tool !== 'files.edit' && <option value="allow">Allow</option>}
                    <option value="off">Off</option>
                  </select>
                </label>
              ))}
          </div>
        </section>
      )}
      {last?.checked > 0 && (
        <p className="result">
          {last.deadline ? <Waiting deadline={last.deadline} note={last.note} /> : last.status} ·{' '}
          {new Date(last.checked).toLocaleString()}
        </p>
      )}
      <footer className="controls">
        {hasTrigger(draft) && (
          <button className="secondary" disabled={busy || changed} onClick={() => sync('test')}>
            {spec.trigger?.test || 'Test connection'}
          </button>
        )}
        {!model && hasTrigger(draft) && (
          <button disabled={busy || changed || !draft.enabled} onClick={() => sync('sync')}>
            <RefreshCw />
            Check now
          </button>
        )}
        <div className="spacer" />
        <button disabled={busy || !changed} className="primary" onClick={() => save()}>
          <Check />
          Save
        </button>
      </footer>
    </div>
  )
}
