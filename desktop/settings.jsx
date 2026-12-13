import { activeModels } from '../src/models.js'
import React, { useState } from 'react'
import {
  Settings2,
  Brain,
  ChevronDown,
  ChevronRight,
  Plus,
  Mail,
  CalendarDays,
  FolderOpen,
  Clock3,
  HardDrive,
  Box,
  Check,
  ExternalLink,
  RefreshCw,
  MessageSquare,
  Trash2
} from 'lucide-react'

export const types = {
  mail: {
    name: 'Email',
    icon: Mail,
    outputs: { 'email.send': 'Send email' },
    schema:
      'Event time, mailbox context, optional sender pseudonym and a validated hint. Subject and body stay in quarantine.'
  },
  watcher: {
    name: 'File / Folder Watcher',
    icon: FolderOpen,
    outputs: { 'files.create': 'Create text file', 'folders.create': 'Create folder' },
    schema:
      'Added, changed or removed · Item identity is hashed. Direct children only. The reader receives names, never file contents.'
  },
  calendar: {
    name: 'Calendar',
    icon: CalendarDays,
    outputs: { 'calendar.create': 'Create event' },
    schema: 'CalDAV additions, changes and removals. Calendar text stays in quarantine.'
  },
  model: { name: 'Model', icon: Brain, outputs: {} }
}
const defaults = {
  mail: { host: '', port: 993, user: '', mailbox: 'INBOX', smtp: '', smtpPort: 465, from: '' },
  calendar: { url: '', user: '' },
  watcher: { path: '' },
  model: { provider: 'regular', url: 'http://127.0.0.1:11434/v1', model: '' }
}
function blank(type) {
  return {
    type,
    name: types[type].name,
    description: '',
    interval: type === 'watcher' ? 10 : 60,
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
function Policy({ label, value, change }) {
  return (
    <select aria-label={label} value={value} onChange={(e) => change(e.target.value)}>
      <option value="ask">Ask</option>
      <option value="allow">Allow</option>
      <option value="off">Off</option>
    </select>
  )
}
function Tabs({ tab, set }) {
  return (
    <div className="tabs">
      {['General', 'Inputs', 'Outputs'].map((t) => (
        <button type="button" className={tab === t ? 'active' : ''} key={t} onClick={() => set(t)}>
          {t}
        </button>
      ))}
    </div>
  )
}
export function Output({ c, tool, run, notify }) {
  const [busy, set] = useState(false)
  const field = (key, label, type = 'text') => (
    <label>
      {label}
      <input name={key} required type={type} maxLength={200} />
    </label>
  )
  const submit = async (e) => {
    e.preventDefault()
    const form = e.currentTarget,
      call = { tool, ...Object.fromEntries(new FormData(form)) }
    if (c.type === 'calendar')
      for (const key of ['start', 'end']) call[key] = new Date(call[key]).toISOString()
    set(true)
    await run('output', { id: c.id, call }, (state) => {
      notify(
        state === 'pending'
          ? 'Submitted to Approvals'
          : state === 'executed'
            ? 'Output completed'
            : state === 'uncertain'
              ? 'Delivery uncertain. Check the destination before trying again.'
              : state
      )
      if (['pending', 'executed'].includes(state)) form.reset()
    })
    set(false)
  }
  return (
    <form className="stack toolform" onSubmit={submit}>
      {c.type === 'calendar' ? (
        <>
          {field('title', 'Event title')}
          <div className="pair">
            {field('start', 'Starts · local time', 'datetime-local')}
            {field('end', 'Ends · local time', 'datetime-local')}
          </div>
        </>
      ) : c.type === 'mail' ? (
        <>
          {field('to', 'Recipient', 'email')}
          {field('title', 'Subject')}
        </>
      ) : (
        field('name', tool === 'files.create' ? 'New file name (.md, .txt or .csv)' : 'New folder name')
      )}
      {['files.create', 'email.send'].includes(tool) && (
        <label>
          Content
          <textarea required name="body" maxLength={65536} />
        </label>
      )}
      <button disabled={busy} className="secondary">
        {busy ? 'Working…' : c[tool] === 'ask' ? 'Submit for approval' : types[c.type].outputs[tool] + ' now'}
      </button>
    </form>
  )
}
function Connection({ original, app, choose }) {
  const { projects, run, connectionBase, status, notify } = app
  const [draft, set] = useState(original),
    [password, key] = useState(''),
    [tab, page] = useState('General'),
    [busy, wait] = useState(false)
  const { type, id } = draft,
    spec = types[type],
    model = type === 'model',
    jev = draft.provider === 'jev'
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
      {!model && <Tabs tab={tab} set={page} />}
      {tab === 'General' && (
        <section className="panel">
          {toggle(
            'enabled',
            model ? 'Enable model' : 'Enable live input',
            model
              ? jev
                ? 'Review proposed tasks with Jev. PA chat stays on the regular model.'
                : 'Use for PA chat and, when Jev is paused or absent, Proposer review.'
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
            {type === 'calendar' && (
              <>
                {field('url', 'CalDAV calendar collection URL', 'https://example.com/calendars/me/work/')}
                {field('user', 'Username')}
              </>
            )}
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
            {type !== 'watcher' && (
              <label>
                {model ? 'API key (optional)' : 'App password'}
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
            <>
              <p>
                Review shares source context, change type, project ID and a fixed task candidate. Raw input
                stays local.
              </p>
              {!jev &&
                toggle(
                  'workspace',
                  'PA workspace and tools',
                  'Share recent turns, project IDs, text file names, listed tools and requested text or memory files. Model drafts always require approval.'
                )}
            </>
          )}
        </section>
      )}
      {tab === 'Inputs' && (
        <section className="panel">
          <p>{spec.schema}</p>
          {toggle('enabled', 'Live input', 'Read-only polling. The first check records the current state.')}
          <div className="stack toolform">
            {field('interval', 'Poll every (seconds)', '60', 'number')}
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
            {type === 'mail' && (
              <button
                className="secondary"
                disabled={changed || busy || !draft.enabled}
                onClick={() => sync('latest')}
              >
                Read latest message once · always ask
              </button>
            )}
          </div>
        </section>
      )}
      {tab === 'Outputs' && (
        <section className="panel">
          <p>Ask sends the exact action to Approvals. Allow runs it immediately. Off removes the action.</p>
          {Object.entries(spec.outputs).map(([tool, title]) => (
            <React.Fragment key={tool}>
              <Row title={title} desc={tool}>
                <Policy label={tool} value={draft[tool]} change={(v) => update(tool, v)} />
              </Row>
              {!changed && draft[tool] !== 'off' && (
                <Output c={draft} tool={tool} run={run} notify={notify} />
              )}
            </React.Fragment>
          ))}
          {changed && <p>Save the connection before using its outputs.</p>}
        </section>
      )}
      {last?.checked > 0 && (
        <p className="result">
          {last.status} · {new Date(last.checked).toLocaleString()}
        </p>
      )}
      <footer className="controls">
        <button className="secondary" disabled={busy || changed} onClick={() => sync('test')}>
          Test connection
        </button>
        {!model && (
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
export default function Settings({ app }) {
  const { connections, options: o, config, run, go, storage } = app
  const [current, choose] = useState(app.project === 'Dreamer' ? 'Dreamer' : 'General'),
    [expanded, expand] = useState(''),
    [tab, page] = useState('General')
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
        {expanded === type && (
          <>
            {list.map((c) => nav(c.id, c.name, null, true))}
            {nav('+' + type, 'Add ' + (type === 'mail' ? 'mailbox' : 'connection'), Plus, true)}
          </>
        )}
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
          A regular model handles PA chat and Proposer review. Enable Jev to take over review. The reader
          stays offline.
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
                        c.provider === 'jev' ? 'Jev' : 'Regular',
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
      {type === 'mail' && (
        <section className="panel">
          {toggle('email', 'Email input', 'Applies to test messages and all mailboxes.')}
          {toggle('sender', 'Sender pseudonyms', 'Expose domain-scoped HMACs on future messages.')}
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
        {nav('Dreamer', 'Dreamer', Clock3)}
        <small>Active tools</small>
        {['mail', 'watcher', 'calendar'].map(group)}
        {nav('Proposer', 'Proposer', Box)}
        <small>System</small>
        {nav('Events', 'Events', Clock3)}
        {nav('Storage', 'Storage', HardDrive)}
      </nav>
      <div className="stack settingsContent">
        {selected ? (
          <Connection key={current + JSON.stringify(found)} original={selected} app={app} choose={choose} />
        ) : types[current] ? (
          list(current)
        ) : (
          <>
            <h2>{current}</h2>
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
                <Row
                  title="Input reader"
                  desc="Always on for enabled inputs. No tools, network or file access."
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
                  desc="No remote model calls or external actions. The worker only proposes changes to PROFILE.md."
                />
                {toggle(
                  'dreamChats',
                  'Review PA conversations',
                  'Scan explicit Fact:, Preference: and Correction: old => new declarations across chats, including archived threads. No raw inputs or model replies.'
                )}
                <Row title="Maintain memory" desc="Applies to assimilation, reflection and consolidation.">
                  <Policy
                    label="memory.maintain"
                    value={o['memory.maintain']}
                    change={(v) => change('memory.maintain', v)}
                  />
                </Row>
                <Row title="Jobs and reports" desc="Set times, select weekdays and inspect past runs.">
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
            {current === 'Events' && (
              <section className="panel">
                <Row title="Scheduled work" desc="Manage dreamer and project reviews.">
                  <button onClick={() => go('Scheduled')}>
                    Scheduled <ChevronRight />
                  </button>
                </Row>
                <Row title="Input history" desc="Inspect sources, answers, permission checks and effects.">
                  <button onClick={() => go('Inputs')}>
                    Inputs <ChevronRight />
                  </button>
                </Row>
                {connections
                  .filter((c) => c.type !== 'model')
                  .map((c) => (
                    <Row
                      title={c.name}
                      key={c.id}
                      desc={c.enabled ? 'Every ' + c.interval + ' seconds' : 'Paused'}
                    >
                      <button onClick={() => choose(c.id)}>Configure</button>
                    </Row>
                  ))}
              </section>
            )}
            {builtin && (
              <>
                <Tabs tab={tab} set={page} />
                <section className="panel">
                  {tab === 'General' ? (
                    <>
                      <Row
                        title="Project workspaces"
                        desc="The proposer asks about relevance and intent before matching a project. Ties use the default."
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
                    [
                      ['projects.add_task', 'Add task from chat or schedule'],
                      ['schedules.create', 'Create a recurring task schedule from chat'],
                      ['projects.complete_task', 'Complete task'],
                      ['projects.add_note', 'Add project note'],
                      ['memory.add', 'Add personal memory'],
                      ['projects.create_task', 'Create a review task'],
                      ['projects.summarise', 'Write a summary']
                    ].map(([key, title]) => (
                      <Row title={title} key={key} desc={key}>
                        <Policy label={key} value={o[key]} change={(v) => change(key, v)} />
                      </Row>
                    ))
                  )}
                </section>
              </>
            )}
          </>
        )}
      </div>
    </div>
  )
}
