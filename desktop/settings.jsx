import { plugins, available, hasTrigger } from '../src/plugins.js'
import { Plug } from 'lucide-react'
import { toolIcons } from './tool-icons.js'
import qrcode from 'qrcode-generator'
import { activeModels } from '../src/models.js'
import ToolCatalog from './tools.jsx'
import { prompts, readerTools, inspections, inputIntro } from '../src/prompts.js'
import React, { useEffect, useState } from 'react'
import {
  Smartphone,
  Settings2,
  Brain,
  ChevronDown,
  ChevronRight,
  Plus,
  FolderOpen,
  Clock3,
  Moon,
  HardDrive,
  ScrollText,
  Check,
  ExternalLink,
  RefreshCw,
  MessageSquare,
  Trash2,
  X
} from 'lucide-react'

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
function blank(type) {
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
function Switch({ label, on, change }) {
  return (
    <button
      type="button"
      role="switch"
      aria-label={label}
      aria-checked={on}
      className={'switch ' + (on ? 'on' : '')}
      onClick={() => change(!on)}
    >
      <span />
    </button>
  )
}
// Counts the watcher quiet period down locally; the host pushes a fresh
// snapshot when the wait ends, a newer change restarts it and ingestion starts.
export function Waiting({ deadline, note }) {
  const left = () => Math.max(0, Math.ceil((deadline - Date.now()) / 1000))
  const [secs, set] = useState(left)
  useEffect(() => {
    set(left())
    const timer = setInterval(() => set(left()), 1000)
    return () => clearInterval(timer)
  }, [deadline])
  return (
    <span>
      Waiting · {secs} second{secs === 1 ? '' : 's'} left
      {note ? ' · ' + note : ''}
    </span>
  )
}
function Row({ title, desc, children }) {
  return (
    <div className="row pref">
      <div className="grow">
        <strong>{title}</strong>
        {desc && <sub>{desc}</sub>}
      </div>
      {children}
    </div>
  )
}
function outputAccess(options, key, enabled = true) {
  if (!enabled || options[key] === 'off' || (key === 'widgetScript' && options['notify.draw'] === 'off'))
    return 'No agent access'
  if (key === 'files.edit') return 'Proposer · current watched input only'
  const roles = ['Proposer', 'Scheduled']
  if (key !== 'memory.add' || options['memory.maintain'] !== 'off') roles.push('Dreamer')
  if (options.chat) roles.push('PA chat')
  return roles.join(' · ')
}

function Policy({ label, value, change }) {
  return (
    <select aria-label={label} value={value} onChange={(e) => change(e.target.value)}>
      <option value="ask">Ask</option>
      {label !== 'memory.note' && <option value="allow">Allow</option>}
      <option value="off">Off</option>
    </select>
  )
}
function Tabs({ tab, set, pages = ['General', 'Inputs'] }) {
  return (
    <div className="tabs">
      {pages.map((t) => (
        <button type="button" className={tab === t ? 'active' : ''} key={t} onClick={() => set(t)}>
          {t}
        </button>
      ))}
    </div>
  )
}
function Connection({ original, app, choose }) {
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
            ...(!feed && Object.keys(spec.outputs).length ? ['Tools'] : [])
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
      {tab === 'Tools' && !feed && (
        <section className="panel">
          <p>
            Readers have no output access. Access includes follow-ups. Ask creates an approval request, Allow
            runs the call straight away and Off removes the tool from the agent.
          </p>
          <div className="stack toolform">
            {Object.entries(spec.outputs).map(([tool, label]) => (
              <label key={tool}>
                {label} {!available(draft, tool) && ' · requires saved API key'}
                <small>
                  {outputAccess(
                    app.options,
                    tool,
                    available(draft, tool) &&
                      draft.enabled &&
                      draft[tool] !== 'off' &&
                      (type !== 'mail' || !!draft.smtp)
                  )}
                </small>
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
function NumberSetting({ value, save, title, desc, label, unit, min, max }) {
  const [draft, edit] = useState(String(value))
  const [saving, setSaving] = useState(false)
  return (
    <Row title={title} desc={desc}>
      <form
        className="inline pollInterval"
        onSubmit={async (e) => {
          e.preventDefault()
          setSaving(true)
          await save(Number(draft))
          setSaving(false)
        }}
      >
        <label className="inline">
          <input
            aria-label={label}
            type="number"
            min={min}
            max={max}
            step="1"
            required
            value={draft}
            onChange={(e) => edit(e.target.value)}
          />
          {unit}
        </label>
        <button className="secondary" disabled={saving || Number(draft) === value}>
          Save
        </button>
      </form>
    </Row>
  )
}

function Contacts({ app: { contacts, roleUsernames, run } }) {
  const [query, search] = useState('')
  const [value, edit] = useState('')
  const results = contacts.filter((entry) => entry.toLowerCase().includes(query.trim().toLowerCase()))
  return (
    <section className="panel">
      <header>
        <h2>
          Allowed contacts <b>{contacts.length}</b>
        </h2>
      </header>
      <p>
        Share an exact address or just a domain with Proposer across all mailboxes. Add both separately to
        share the domain for other senders, or add *@domain to admit every username there. Role usernames such
        as no-reply@ or support@ are always visible; Proposer sees them as username@domain code until you
        allow their domain here. This never verifies a sender or permits replies.
      </p>
      {/* Read-only: these role usernames are always admitted and cannot be edited here. */}
      <p className="muted">Always visible usernames, domain masked: {roleUsernames.join(', ')}</p>
      <form
        className="contactControls row"
        onSubmit={(e) => {
          e.preventDefault()
          run('contact', { action: 'add', value }, () => edit(''))
        }}
      >
        <input
          className="grow"
          aria-label="Email address or domain"
          placeholder="name@example.com, example.com or *@example.com"
          value={value}
          onChange={(e) => edit(e.target.value)}
        />
        <button className="secondary" disabled={!value.trim()}>
          Add contact
        </button>
      </form>
      <div className="row">
        <input
          type="search"
          aria-label="Search allowed contacts"
          placeholder="Search allowed contacts"
          value={query}
          onChange={(e) => search(e.target.value)}
        />
      </div>
      {results.map((entry) => (
        <Row
          key={entry}
          title={entry}
          desc={
            entry.startsWith('*@')
              ? 'All usernames at this domain'
              : entry.includes('@')
                ? 'Email address'
                : 'Domain only'
          }
        >
          <button
            className="secondary"
            aria-label={'Remove ' + entry}
            onClick={() => run('contact', { action: 'remove', value: entry })}
          >
            Remove
          </button>
        </Row>
      ))}
      {!results.length && <p>{contacts.length ? 'No matching contacts.' : 'No allowed contacts yet.'}</p>}
    </section>
  )
}

export default function Settings({ app }) {
  const { connections, options: o, config, run, go, storage, open } = app
  const latestDream = app.events.find((e) => e.topic === 'dream.run')
  const [current, choose] = useState(app.project === 'Dreamer' ? 'Dreamer' : 'General'),
    [expanded, expand] = useState(''),
    [tab, page] = useState('General'),
    [promptDraft, setPromptDraft] = useState(null)
  const change = (key, value) => run('settings', { key, value, base: config })
  const toggle = (key, title, desc) => (
    <Row title={title} desc={desc}>
      <Switch label={title} on={o[key]} change={(v) => change(key, v)} />
    </Row>
  )
  const nav = (id, name, Icon, child = false) => (
    <button
      key={id}
      className={
        (child ? 'child ' : '') +
        (current === id ||
        (id === 'model' && (current === '+model' || current === '+jev' || found?.type === 'model'))
          ? 'active'
          : '')
      }
      onClick={() => {
        choose(id)
        page('General')
      }}
    >
      {Icon && <Icon />}
      {name}
    </button>
  )
  const found = connections.find((c) => c.id === current)
  const selected =
    current === '+jev'
      ? {
          ...blank('model'),
          name: 'Jev',
          provider: 'jev',
          url: 'https://api.typesafe.ai/v1',
          model: 'jev-latest'
        }
      : found || (current.startsWith('+') ? blank(current.slice(1)) : null)
  const group = (type) => {
    const spec = types[type],
      list = connections.filter((c) => c.type === type)
    return (
      <div key={type}>
        <button
          className={current === type ? 'active' : ''}
          onClick={() => {
            expand(expanded === type ? '' : type)
            choose(type)
            page('General')
          }}
        >
          <spec.icon />
          {spec.name}
          <div className="spacer" />
          {expanded === type ? <ChevronDown /> : <ChevronRight />}
        </button>
        {expanded === type && list.map((c) => nav(c.id, c.name, null, true))}
      </div>
    )
  }
  const active = activeModels(connections)
  const list = (type) => (
    <div className="stack">
      <header>
        <h2>{type === 'model' ? 'Models' : types[type].name}</h2>
        {type === 'model' && (
          <button className="secondary" onClick={() => choose('+jev')}>
            <Plus />
            Add Jev model
          </button>
        )}
        <button className="secondary" onClick={() => choose('+' + type)}>
          <Plus />
          Add {type === 'mail' ? 'mailbox' : type === 'model' ? 'regular model' : 'connection'}
        </button>
      </header>
      {type === 'model' && (
        <p>
          Use a regular model with function calling for separate reader, proposer and PA chats. Jev can answer
          reader questions and review tasks. Reader chats receive raw inputs.
        </p>
      )}
      <section className="panel">
        {connections
          .filter((c) => c.type === type)
          .map((c) => (
            <button className="row pref" key={c.id} onClick={() => choose(c.id)}>
              <div className="grow">
                <strong>{c.name}</strong>
                <sub>
                  {type === 'model'
                    ? [
                        c.provider === 'reader-jev'
                          ? 'Jev reader'
                          : c.provider === 'reader'
                            ? 'Regular reader'
                            : c.provider === 'jev'
                              ? 'Jev'
                              : 'Regular',
                        c.model,
                        active.chat === c && 'PA chat',
                        active.review === c && 'Proposer review'
                      ]
                        .filter(Boolean)
                        .join(' · ')
                    : c.description || c.path || c.host || c.url}
                </sub>
              </div>
              {c.enabled ? 'Enabled' : 'Paused'}
              <ChevronRight />
            </button>
          ))}
        {!connections.some((c) => c.type === type) && <p>No connections yet.</p>}
      </section>
      {types[type].help && (
        <section className="panel">
          <p>{types[type].schema}</p>
          <p>{types[type].help}</p>
        </section>
      )}
      {type === 'mail' && <Contacts app={app} />}
      {type !== 'model' && (
        <section className="panel">
          {type === 'mail' && (
            <>
              {toggle('email', 'Email input', 'Applies to test messages and all mailboxes.')}
              {toggle('sender', 'Sender pseudonyms', 'Expose domain-scoped HMACs on future messages.')}
            </>
          )}
          {(!plugins[type] || types[type].trigger) && (
            <NumberSetting
              title="Polling interval"
              desc="Applies to every enabled connection for this tool. Choose 5 to 86,400 seconds."
              label="Poll every (seconds)"
              unit="seconds"
              min={5}
              max={86400}
              key={'poll-' + type + o[type + 'Interval']}
              value={o[type + 'Interval']}
              save={(seconds) => change(type + 'Interval', seconds)}
            />
          )}
          {Object.entries(types[type].settings ?? {}).map(([key, setting]) => (
            <NumberSetting
              {...setting}
              key={key + o[key]}
              value={o[key]}
              save={(value) => change(key, value)}
            />
          ))}
          {type === 'watcher' && (
            <NumberSetting
              title="Wait after a change"
              desc="Detected changes wait this long before processing, so bursts settle into one batch. A newer change restarts the countdown. Applies to every file watcher. Choose 0 to 86,400 seconds; 0 processes changes as soon as they are detected."
              label="Wait after a change (seconds)"
              unit="seconds"
              min={0}
              max={86400}
              key={'delay-' + type + o.watcherDelay}
              value={o.watcherDelay}
              save={(seconds) => change('watcherDelay', seconds)}
            />
          )}
        </section>
      )}
    </div>
  )
  const builtin = current === 'Proposer'
  return (
    <div className="settingsLayout">
      <nav className="settingsNav">
        {nav('General', 'General', Settings2)}
        {nav('model', 'Models', Brain)}
        {nav('Dreamer', 'Dreamer', Moon)}
        <small>Active tools</small>
        {['mail', 'watcher', ...Object.keys(plugins)].map(group)}
        {nav('Proposer', 'Proposer', toolIcons.proposer)}
        {nav('Workspace', 'Workspace', toolIcons.workspace)}
        <small>System</small>
        {nav('Devices', 'Devices', Smartphone)}
        {nav('Events', 'Events', Clock3)}
        {nav('Storage', 'Storage', HardDrive)}
        {nav('Prompts', 'Prompts', ScrollText)}
      </nav>
      <div className="stack settingsContent">
        {selected ? (
          <Connection key={current + JSON.stringify(found)} original={selected} app={app} choose={choose} />
        ) : types[current] ? (
          list(current)
        ) : (
          <>
            <h2>
              {current === 'Dreamer' && <Moon />}
              {current}
            </h2>
            {current === 'Devices' && <DeviceSettings app={app} />}
            {current === 'Workspace' && (
              <>
                <section className="panel workspaceControls">
                  <Row
                    title="Sandbox"
                    desc={
                      o.sandbox
                        ? 'Keep tools inside eligible workspaces and granted files.'
                        : 'Off. Tools run with your account’s access to local files and the network.'
                    }
                  >
                    <Switch
                      label="Sandbox"
                      on={o.sandbox}
                      change={(enabled) => {
                        if (
                          enabled ||
                          window.confirm(
                            'Turn off isolation for this workspace? Allowed tools can access files outside the workspace. Bash can run commands with your account permissions, including network access, during automatic input reviews.'
                          )
                        )
                          run('sandbox', { enabled })
                      }}
                    />
                  </Row>
                  {[
                    ...Object.entries(inspections).map(([name, spec]) => [name, spec.key, spec.description]),
                    ['edit', 'workspace.edit', 'Replace an exact text match.'],
                    ['write', 'workspace.write', 'Create or replace a text file.'],
                    [
                      'rm',
                      'workspace.rm',
                      'Move one text file to trash. Protected files and folders stay in place.'
                    ]
                  ].map(([name, key, description]) => (
                    <Row
                      key={name}
                      title={name}
                      desc={
                        name === 'bash'
                          ? o.sandbox
                            ? 'macOS only. ' + description
                            : 'Run commands directly on this Mac, including file changes and network requests.'
                          : name === 'ls'
                            ? 'List files and folders in a directory.'
                            : description
                      }
                    >
                      <select
                        aria-label={'workspace.' + name}
                        value={o.workspaceTools ? o[key] : 'off'}
                        disabled={name === 'bash' && o.sandbox && !app.bashAvailable}
                        onChange={(e) => change(key, e.target.value)}
                      >
                        <option value="off">Deny</option>
                        <option value="ask">{key.startsWith('workspace.') ? 'Ask for all' : 'Ask'}</option>
                        {key.startsWith('workspace.') && <option value="askOutside">Ask for outside</option>}
                        <option value="allow">Allow</option>
                      </select>
                    </Row>
                  ))}
                  <p>
                    Ask for outside lets PA and Proposer change files in the selected project or Memory
                    automatically. Other paths require approval and Sandbox off. Dreamer keeps its private
                    note and profile exceptions for edit and write.
                  </p>
                </section>
                <section className="panel">
                  <Row
                    title="Additional files"
                    desc="Selected text files are readable by Proposer across inputs as @extra. Choose only files you want to share with the model. Replacing a file requires granting access again."
                  >
                    <button className="secondary" onClick={() => run('grantFile')}>
                      <Plus /> Add files
                    </button>
                  </Row>
                  {app.extraFiles.map((g) => (
                    <Row key={g.path} title={g.path} desc="Read only">
                      <button onClick={() => run('revokeFile', { path: g.path })}>Remove access</button>
                    </Row>
                  ))}
                </section>
              </>
            )}
            {current === 'General' && (
              <section className="panel">
                {toggle(
                  'keepRunning',
                  'Stay running when the window closes',
                  'Keep polling and scheduled work active. Reopen from the Dock or quit with ⌘Q.'
                )}
                {toggle(
                  'showMemory',
                  'Show memory usage',
                  'Display estimated app RAM in the sidebar. Shared memory can be counted more than once.'
                )}
                <Row
                  title="Default project"
                  desc="Used when the proposer finds no clear match or a chat has no preferred project."
                >
                  <select
                    aria-label="Default project"
                    value={o.fallback}
                    onChange={(e) => change('fallback', e.target.value)}
                  >
                    {app.projects.map((p) => (
                      <option key={p.id} value={p.id}>
                        {p.name}
                      </option>
                    ))}
                  </select>
                </Row>
                <NumberSetting
                  key={o.modelTimeoutMinutes}
                  title="Model timeout"
                  desc="Time to wait for each model request. Defaults to 20 minutes. Changes apply to new requests."
                  label="Model timeout (minutes)"
                  unit="minutes"
                  min={1}
                  max={1440}
                  value={o.modelTimeoutMinutes}
                  save={(minutes) => change('modelTimeoutMinutes', minutes)}
                />
                <Row
                  title="Input reader"
                  desc="Automatic with a regular model. The reader gets raw inputs, while the proposer gets validated answers and text you approve."
                />
                <Row
                  title="Active workspace"
                  desc={
                    app.sample
                      ? 'Sample workspace · live connections still perform real actions.'
                      : 'Personal workspace'
                  }
                />
              </section>
            )}
            {current === 'Dreamer' && (
              <section className="panel">
                <Row
                  title="Local memory maintenance"
                  desc="Dreamer reads all four memory files in full. Your own edits can exceed the limits. Each run starts a new chat for all its jobs."
                />
                <Row title="Conversation" desc="Inspect Dreamer runs, tool calls and follow-up commands.">
                  <button disabled={!latestDream} onClick={() => go('Chat', latestDream.id)}>
                    See last chat
                  </button>
                </Row>
                <Row
                  title="Agent prompt"
                  desc="The persona that leads the Dreamer's prompts, stored in settings. Dreamer maintains supporting knowledge under dreamer/ inside @memory."
                >
                  <button onClick={() => setPromptDraft(o.dreamerPrompt)}>Edit prompt</button>
                </Row>
                {toggle(
                  'dreamChats',
                  'Review PA conversations',
                  'Share recent owner messages, PA replies (including archived chats) and checked Proposer answers with the Dreamer model. Local declaration review also uses this setting.'
                )}
                <NumberSetting
                  key={'memory' + o.dreamMemoryLimit}
                  title="MEMORY.md limit"
                  label="MEMORY.md limit"
                  unit="characters"
                  min={1}
                  max={65536}
                  value={o.dreamMemoryLimit}
                  save={(n) => change('dreamMemoryLimit', n)}
                  desc="Applies separately to MEMORY.md, AGENT.md and SOUL.md after a Dreamer edit."
                />
                <NumberSetting
                  key={'user' + o.dreamUserLimit}
                  title="USER.md limit"
                  label="USER.md limit"
                  unit="characters"
                  min={1}
                  max={65536}
                  value={o.dreamUserLimit}
                  save={(n) => change('dreamUserLimit', n)}
                  desc="Maximum length after a Dreamer edit. Reads and your own edits can be longer."
                />
                <Row
                  title="Maintain memory"
                  desc="Allow lets Dreamer update MEMORY.md and USER.md without approval, including model edits. Private Dreamer notes save automatically when workspace tools are enabled."
                >
                  <Policy
                    label="memory.maintain"
                    value={o['memory.maintain']}
                    change={(v) => change('memory.maintain', v)}
                  />
                </Row>
                <Row
                  title="Jobs and reports"
                  desc="Choose which Dreamer jobs to run and inspect their latest events."
                >
                  <button className="secondary" onClick={() => go('Scheduled')}>
                    Scheduled <ChevronRight />
                  </button>
                </Row>
              </section>
            )}
            {current === 'Storage' && (
              <section className="panel">
                {[
                  ['eventDays', 'Delete events after', 'Clears finished input history and raw sources.'],
                  [
                    'conversationDays',
                    'Delete inactive chats after',
                    'Includes archived chats. Measured from the last message.'
                  ]
                ].map(([key, label, desc]) => (
                  <Row title={label} desc={desc} key={key}>
                    <select
                      aria-label={label}
                      value={o[key]}
                      onChange={(e) => {
                        const days = Number(e.target.value)
                        if (
                          !days ||
                          confirm(
                            'Delete qualifying history after ' +
                              days +
                              ' days? This starts on the next cleanup check and cannot be undone.'
                          )
                        )
                          change(key, days)
                      }}
                    >
                      {[...new Set([0, 7, 14, 30, 60, 90, 180, 365, o[key]])].map((n) => (
                        <option key={n} value={n}>
                          {n ? n + ' days' : 'Never'}
                        </option>
                      ))}
                    </select>
                  </Row>
                ))}
                <Row
                  title="What stays"
                  desc="Unresolved approvals, uncertain actions, saved files, versions and duplicate detection records are kept. Cleanup runs hourly and after settings change."
                />
                <Row title="Workspace directory" desc={storage}>
                  <button onClick={() => run('reveal')}>
                    Show in Finder <FolderOpen />
                  </button>
                </Row>
                <Row
                  title="Configuration"
                  desc="config/policy.json and config/connections.json. Passwords and keys use OS encryption in config/credentials.json."
                />
                <Row
                  title="History and quarantine"
                  desc="journal.sqlite stores plaintext source data and previous versions. Keep this directory private."
                />
              </section>
            )}
            {current === 'Prompts' && (
              <section className="panel">
                <p>
                  The proposer gets USER.md, SOUL.md, AGENT.md and MEMORY.md, plus PROJECT.md, TASKS.md and
                  SUMMARY.md for eligible projects. The reader gets the original in a separate chat. Only
                  checked answers and text you approve reach the proposer.
                </p>
                {[
                  [
                    'Proposer triage',
                    'The regular model needs function calling. The final turn follows the limit in Proposer → General.',
                    prompts.triage
                  ],
                  [
                    'Example input',
                    'The host adds workspace context, arrival time, hint, available fields and remaining rounds.',
                    inputIntro('email', '00:02 UTC', 'invoice')
                  ],
                  ['Reader · Topic hint', 'The first response must be one English word.', prompts.hint],
                  ['Reader · SafeTypes', 'Specific numbers and calendar facts.', prompts.safe],
                  ['Reader · Ask', 'You decide which answers to share.', prompts.text]
                ].map(([title, desc, body]) => (
                  <div className="promptBlock" key={title}>
                    <strong>{title}</strong>
                    <sub>{desc}</sub>
                    <pre className="promptView">{body}</pre>
                  </div>
                ))}
                <h3>Proposer tools</h3>
                <ToolCatalog app={app} />
              </section>
            )}
            {current === 'Events' && (
              <section className="panel">
                <Row title="Scheduled work" desc="Manage Dreamer and scheduled tasks.">
                  <button onClick={() => go('Scheduled')}>
                    Scheduled <ChevronRight />
                  </button>
                </Row>
                <Row title="Input history" desc="Inspect sources, answers, permission checks and effects.">
                  <button onClick={() => go('Inputs')}>
                    Inputs <ChevronRight />
                  </button>
                </Row>
              </section>
            )}
            {builtin && (
              <>
                <Tabs tab={tab} set={page} pages={['General', 'Inputs', 'Outputs']} />
                <section className="panel">
                  {tab === 'General' ? (
                    <>
                      <Row
                        title="Maximum proposals per input"
                        desc="The assistant chooses which actions to propose together. Review each separately. Reader questions have their own limit."
                      >
                        <select
                          aria-label="Maximum proposals per input"
                          value={o.proposalLimit}
                          onChange={(e) => change('proposalLimit', Number(e.target.value))}
                        >
                          {Array.from({ length: 10 }, (_, index) => index + 1).map((n) => (
                            <option key={n} value={n}>
                              {n === 2 ? '2 (default)' : n}
                            </option>
                          ))}
                        </select>
                      </Row>
                      <Row
                        title="Maximum model turns per review"
                        desc="Every model response counts as one turn, however many independent calls it contains. Each tool has its own smaller limit. Start a chat message with /finish to allow twice this many turns for that request."
                      >
                        <input
                          className="budgetInput"
                          aria-label="Maximum model turns per review"
                          type="number"
                          min="1"
                          max="100"
                          step="1"
                          defaultValue={o.toolBudget}
                          onBlur={(e) => {
                            const value = Number(e.target.value)
                            if (Number.isInteger(value) && value >= 1 && value <= 100)
                              change('toolBudget', value)
                            else e.target.value = o.toolBudget
                          }}
                        />
                      </Row>
                      <Row
                        title="Project workspaces"
                        desc="The proposer uses project briefs, summaries and tasks to choose an eligible project."
                      >
                        <button onClick={() => app.open({ type: 'new', kind: 'Project' })}>
                          New project
                        </button>
                      </Row>
                      <Row title="Tasks" desc="Capture a next action for a project.">
                        <button onClick={() => app.open({ type: 'new', kind: 'Task' })}>New task</button>
                      </Row>
                      <Row
                        title="Personal assistant"
                        desc="Each conversation keeps its own history and preferred project."
                      >
                        <button
                          onClick={() =>
                            run('thread', { title: 'New chat' }, (id) => {
                              sessionStorage.setItem(app.storage, id)
                              go('Chat')
                            })
                          }
                        >
                          New chat
                        </button>
                      </Row>
                      <Row title="Scheduled tasks" desc="Create a recurring task for selected weekdays.">
                        <button onClick={() => go('Scheduled', 'new')}>New job</button>
                      </Row>
                    </>
                  ) : tab === 'Inputs' ? (
                    <>
                      {toggle('chat', 'Direct chat', 'PA commands and model messages')}
                      {toggle(
                        'email',
                        'Mail inputs',
                        'Allow incoming mail and local email examples. Manage individual sources under Active tools.'
                      )}
                      <h3>Reader tools</h3>
                      <p>These switches control new questions. The initial one-word hint stays on.</p>
                      {Object.entries(readerTools).map(([name, { title, description }]) => (
                        <React.Fragment key={name}>
                          {toggle('reader.' + name, title, description)}
                        </React.Fragment>
                      ))}
                      <Row
                        title="Project selection"
                        desc="Set a fixed destination in a connection or use automatic matching."
                      >
                        <button onClick={() => choose('General')}>
                          Defaults <ChevronRight />
                        </button>
                      </Row>
                    </>
                  ) : (
                    <>
                      <p>
                        Access includes follow-ups. Readers cannot call outputs. Project restrictions and
                        approval checks still apply. PA requests for these outputs and free-form task and
                        memory additions require approval.
                      </p>
                      {[
                        ['projects.add_task', 'Add a task'],
                        ['schedules.create', 'Create a schedule'],
                        ['notify.user', 'Post a notification to Inbox'],
                        ['notify.draw', 'Show a tile on Overview'],
                        ['widgetScript', 'Run JavaScript to build widget views (also requires notify.draw)'],
                        ['projects.complete_task', 'Complete task'],
                        ['projects.add_note', 'Add project note'],
                        ['memory.add', 'Add personal memory'],
                        ['projects.create_task', 'Create a review task'],
                        ['memory.note', 'Save an approval-gated memory note from a source']
                      ].map(([key, title]) => (
                        <Row title={title} key={key} desc={key + ' · ' + outputAccess(o, key)}>
                          <Policy
                            label={key}
                            value={key === 'memory.note' && o[key] === 'allow' ? 'ask' : o[key]}
                            change={(v) => change(key, v)}
                          />
                        </Row>
                      ))}
                    </>
                  )}
                </section>
              </>
            )}
          </>
        )}
      </div>
      {promptDraft !== null && (
        <div
          className="shade"
          onMouseDown={(e) => {
            if (e.target === e.currentTarget) setPromptDraft(null)
          }}
        >
          <section className="modal" role="dialog" aria-label="Agent prompt">
            <header>
              <h2>Agent prompt</h2>
              <button aria-label="Close" onClick={() => setPromptDraft(null)}>
                <X />
              </button>
            </header>
            <textarea
              aria-label="Agent prompt"
              rows={16}
              style={{ width: '100%' }}
              value={promptDraft}
              onChange={(e) => setPromptDraft(e.target.value)}
            />
            <footer style={{ display: 'flex', gap: 8 }}>
              <button
                className="primary"
                disabled={promptDraft === o.dreamerPrompt}
                onClick={() => {
                  change('dreamerPrompt', promptDraft)
                  setPromptDraft(null)
                }}
              >
                Save
              </button>
              <button onClick={() => setPromptDraft(null)}>Discard</button>
            </footer>
          </section>
        </div>
      )}
    </div>
  )
}

function PairCode({ value }) {
  const qr = qrcode(0, 'M')
  qr.addData(value)
  qr.make()
  const size = qr.getModuleCount()
  let path = ''
  for (let y = 0; y < size; y++)
    for (let x = 0; x < size; x++) if (qr.isDark(y, x)) path += 'M' + x + ' ' + y + 'h1v1h-1z'
  return (
    <svg
      role="img"
      aria-label="Pairing QR code"
      style={{ width: 265, height: 265 }}
      viewBox={`-4 -4 ${size + 8} ${size + 8}`}
      shapeRendering="crispEdges"
    >
      <rect x="-4" y="-4" width={size + 8} height={size + 8} fill="white" />
      <path d={path} fill="black" />
    </svg>
  )
}
function DeviceSettings({ app: { devices: d, run, sample } }) {
  const send = (action, id) => run('devices', { action, id, sample })
  return (
    <>
      <section className="panel">
        <Row
          title={sample ? 'Sample workspace' : 'Personal workspace'}
          desc="Phones can read tasks and active chats, and send PA messages. Workspace access also shares project and memory documents, Overview, Inbox, input history and chat activity with every paired phone. Phones can mark notifications read and dismiss widgets. Allowed actions can run immediately. Enable approvals separately for each trusted phone."
        >
          {!d.session && !d.locked && !d.pairing && (
            <button className="primary" onClick={() => send('begin')}>
              <Plus />
              Add device
            </button>
          )}
        </Row>
        {d.expanded === false && !d.pairing && (
          <Row
            title="Only tasks and chat are shared"
            desc="Remove any phones you no longer trust before enabling workspace access."
          >
            <button className="primary" onClick={() => send('expand')}>
              Enable workspace for all paired phones
            </button>
          </Row>
        )}
        {d.session && (
          <Row title="Temporary daemon connection" desc="Restart in desktop mode to manage saved devices." />
        )}
        {d.error && (
          <Row title={d.error}>
            {!!d.ids.length && !d.locked && <button onClick={() => send('retry')}>Retry</button>}
          </Row>
        )}
        {d.pairing && (
          <div style={{ textAlign: 'center', padding: 18 }}>
            {d.candidate ? (
              <>
                <h3>Does this ID match your phone?</h3>
                <h2 style={{ justifyContent: 'center', fontFamily: 'monospace' }}>
                  {d.candidate.slice(0, 12)}
                </h2>
                <button className="primary" onClick={() => send('approve', d.candidate)}>
                  Allow device
                </button>
              </>
            ) : d.qr ? (
              <>
                <PairCode value={d.qr} />
                <p>In Proposer on Android, scan this code or choose a photo of it.</p>
                <p>Expires after 90 seconds. Keep this code private.</p>
              </>
            ) : (
              <p>Creating pairing code…</p>
            )}
            <button onClick={() => send('cancel')}>Cancel</button>
          </div>
        )}
      </section>
      <section className="panel">
        <Row
          title="Paired devices"
          desc={
            d.ids.length
              ? d.mac
                ? 'Iroh is listening. Keep Proposer running for phone access.'
                : 'Starting phone access…'
              : 'No paired phones in this workspace.'
          }
        />
        {d.ids.map((id) => (
          <Row
            key={id}
            title={'Android · ' + id.slice(0, 12)}
            desc={<code style={{ wordBreak: 'break-all', userSelect: 'text' }}>{id}</code>}
          >
            {!d.session &&
              d.expanded &&
              !d.pairing &&
              (d.reviewers.includes(id) ? (
                <button onClick={() => send('disableReview', id)}>Disable approvals</button>
              ) : (
                <button
                  className="secondary"
                  onClick={() => {
                    if (
                      confirm(
                        'Allow Android ' +
                          id.slice(0, 12) +
                          ' to view held text and exact tool requests, share sender information and approve or reject actions including file edits and external sends?'
                      )
                    )
                      send('enableReview', id)
                  }}
                >
                  Enable approvals
                </button>
              ))}
            {!d.session &&
              d.expanded &&
              !d.pairing &&
              (d.originals.includes(id) ? (
                <button onClick={() => send('disableOriginals', id)}>Disable originals</button>
              ) : (
                <button
                  className="secondary"
                  onClick={() => {
                    if (
                      confirm(
                        'Allow Android ' +
                          id.slice(0, 12) +
                          ' to read all retained and future original emails, sender addresses, watched file paths, contents and diffs, calendar changes and tool inputs in this workspace? This can include private information. Disabling access cannot recall data already viewed.'
                      )
                    )
                      send('enableOriginals', id)
                  }}
                >
                  Enable originals
                </button>
              ))}
            {!d.session && <button onClick={() => send('remove', id)}>Remove</button>}
          </Row>
        ))}
        {d.mac && (
          <Row
            title="Mac ID"
            desc={<code style={{ wordBreak: 'break-all', userSelect: 'text' }}>{d.mac}</code>}
          />
        )}
      </section>
    </>
  )
}
