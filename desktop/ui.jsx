import { DisclosurePreview } from './disclosure.jsx'
import { activeModels } from '../src/models.js'
import { mailParts } from '../src/mail-parts.js'
import { plugins, searchTools } from '../src/plugins.js'
import { PipeReview, CallFields, Changes, FileChanges, ScheduleChange } from './approval.jsx'
import { describeApproval, describeDisclosure } from '../src/approval-labels.js'
import { isReviewFailure } from './timeline.js'
import Timeline, { ReviewFailure } from './timeline.jsx'
import Chat, { Reflection, ChatNav, hasDraft, selectedChat, setupDraft } from './chat.jsx'
import Scheduled from './scheduled.jsx'
import Settings, { Waiting } from './settings.jsx'
import React, { useEffect, useState, useRef, useContext, createContext } from 'react'
import { createRoot } from 'react-dom/client'
import {
  CalendarDays,
  Wrench,
  LayoutDashboard,
  Inbox,
  CircleCheck,
  FolderClosed,
  Brain,
  MessagesSquare,
  Activity,
  Bot,
  Settings2,
  ArrowUpRight,
  ChevronRight,
  ChevronDown,
  Search,
  Plus,
  Mail,
  ListChecks,
  Clock3,
  FileText,
  Check,
  X,
  ArrowRight,
  Send,
  RefreshCw,
  History,
  ShieldCheck,
  Layers,
  PanelLeft,
  Plane,
  Moon,
  ArrowLeft,
  SlidersHorizontal,
  Pencil,
  Trash2,
  Database,
  Cog
} from 'lucide-react'
import Landscape from './landscape.jsx'

const ctx = createContext()
const useApp = () => useContext(ctx)
const nav = {
  Overview: LayoutDashboard,
  Inbox,
  'To-do': CircleCheck,
  Projects: FolderClosed,
  Memory: Brain,
  Chat: MessagesSquare,
  Inputs: Activity,
  Scheduled: Clock3,
  Settings: Settings2
}
const topics = {
  'plugin.input': { label: 'Tool input', icon: FileText },
  'calendar.changed': { label: 'Calendar change', icon: CalendarDays },
  'file.changed': { label: 'File change', icon: FileText },
  'output.requested': { label: 'Tool output', icon: Wrench },
  'email.received': { label: 'Email received', icon: Mail },
  'review.due': { label: 'Project review', icon: FolderClosed },
  'owner.edit': { label: 'Workspace edit', icon: Pencil },
  'task.due': { label: 'Scheduled task', icon: Clock3 },
  'dream.run': { label: 'Dreamer', icon: Moon },
  'proposer.command': { label: 'Proposer command', icon: Bot },
  'chat.received': { label: 'Chat message', icon: MessagesSquare }
}
const actors = {
  scheduler: 'Scheduler',
  external: 'Tool output',
  inspection: 'Proposer',
  proposer: 'Proposer',
  pa: 'Personal assistant',
  dream: 'Dream worker',
  owner: 'You'
}
const date = (s) =>
  new Date(s.replace(' ', 'T') + 'Z').toLocaleString(undefined, {
    day: 'numeric',
    month: 'short',
    hour: '2-digit',
    minute: '2-digit'
  })
const emailDate = (s) =>
  new Date(s).toLocaleString(undefined, {
    day: 'numeric',
    month: 'short',
    year: 'numeric',
    hour: '2-digit',
    minute: '2-digit'
  })
// Quarantined mail stores the subject as the body's first line. Records newer than that change carry
// it as a field; CLI fixtures and single-line bodies have no reliable subject, so never guess one.
const tasks = (p) =>
  p.docs['TASKS.md'].split('\n').flatMap((line, n) => {
    const match = /^- \[([ xX])\] (.*)/.exec(line)
    const input = Number(/ <!-- unverified input ([1-9]\d*) -->$/.exec(line)?.[1])
    return match ? [{ p, n, input, done: match[1] !== ' ', text: match[2].split(' <!--')[0] }] : []
  })
function Empty({ children }) {
  return <div className="empty">{children}</div>
}
function Tag({ children, tone = '' }) {
  return <span className={'tag ' + tone}>{children}</span>
}
function Glyph({ icon: Icon, tone = '' }) {
  return (
    <span className={'glyph ' + tone}>
      <Icon size={18} />
    </span>
  )
}
function Modal({ title, children, wide = false }) {
  const { open } = useApp()
  return (
    <div
      className="shade"
      onMouseDown={(e) => {
        if (e.target === e.currentTarget) open(null)
      }}
    >
      <section className={'modal ' + (wide ? 'wide' : '')} role="dialog" aria-label={title}>
        <header>
          <h2>{title}</h2>
          <button aria-label="Close" onClick={() => open(null)}>
            <X />
          </button>
        </header>
        {children}
      </section>
    </div>
  )
}

function MemoryUsage() {
  const [mb, set] = useState()
  useEffect(() => {
    const refresh = () =>
      window.owner
        .request('metrics')
        .then(({ result }) => set(result))
        .catch(() => set())
    refresh()
    const interval = setInterval(refresh, 5000)
    return () => clearInterval(interval)
  }, [])
  return (
    mb != null && (
      <div className="ram" title="Combined process working sets, including shared memory">
        <Activity /> {mb} MB RAM
      </div>
    )
  )
}
function Root() {
  const [opening, starting] = useState(false)
  const [data, set] = useState(),
    [page, setPage] = useState('Overview'),
    [modal, open] = useState(),
    [toast, notify] = useState(''),
    [collapsed, fold] = useState(false),
    [initialFile, setInitialFile] = useState(null),
    [project, select] = useState(null)
  const safeToLeave = () =>
    !document.querySelector('.editorPane[data-dirty="true"]') || confirm('Discard unsaved edits?')
  const go = (name, id = null, file = null) => {
    if (!safeToLeave()) return
    // Leaving a chat the owner never wrote to leaves nothing behind.
    const here =
      page === 'Chat' ? selectedChat({ threads: data.threads, storage: data.storage, project }) : null
    const next =
      name === 'Chat' ? selectedChat({ threads: data.threads, storage: data.storage, project: id }) : null
    if (
      here &&
      here.id !== next?.id &&
      here.title === 'New chat' &&
      !here.archived &&
      !hasDraft(data.storage, here.id)
    )
      run('thread', { drop: here.id })
    open(null)
    setInitialFile(file)
    setPage(name)
    select(id)
    document.querySelector('main')?.scrollTo(0, 0)
  }
  const run = async (command, payload, success, failure = notify) => {
    try {
      const response = await window.owner.request(command, payload)
      if (response.state && typeof response.state === 'object') set(response.state)
      success?.(response.result ?? response)
    } catch (e) {
      failure(e.message.split('Error: ').pop())
    }
  }
  useEffect(() => {
    run('snapshot')
    window.owner.onRefresh(() => run('snapshot'))
    const key = (e) => {
      if (e.key === 'Escape') open(null)
      if ((e.metaKey || e.ctrlKey) && e.key === 'k') {
        e.preventDefault()
        open({ type: 'search' })
      }
    }
    window.addEventListener('keydown', key)
    return () => window.removeEventListener('keydown', key)
  }, [])
  useEffect(() => {
    const timer = setTimeout(() => notify(''), 4000)
    return () => clearTimeout(timer)
  }, [toast])
  if (!data) return <div className="empty">{toast || 'Opening workspace…'}</div>
  const projects = data.projects
    .map((p) => ({
      ...p,
      name:
        p.name ||
        p.docs['PROJECT.md'].match(/^# (.+)/m)?.[1] ||
        p.id
          .split('-')
          .map((w) => w[0]?.toUpperCase() + w.slice(1))
          .join(' ')
    }))
    .sort(
      (a, b) =>
        Number(b.id === data.options.fallback) - Number(a.id === data.options.fallback) ||
        a.name.localeCompare(b.name)
    )
  const name = (id) =>
    projects.find((p) => p.id === id)?.name ||
    { '@memory': 'Personal memory', '@config': 'Settings', '@prompts': 'Prompts' }[id] ||
    id
  const all = projects.flatMap(tasks)
  const items = all.filter((t) => !t.done)
  const inboxCount = approvalCount(data) + data.messages.filter((m) => !m.read).length
  const state = { ...data, projects, items, all, name, run, go, open, notify, page, project }
  const add = (type) => open({ type: 'new', kind: type })
  const current = page === 'Projects' ? projects.find((p) => p.id === project) : null
  const pages = {
    Overview: <Overview />,
    Inbox: <InboxPage />,
    'To-do': <Todos />,
    Projects: current ? (
      <ProjectFiles key={current.id + ':' + initialFile} initialFile={initialFile} item={current} />
    ) : (
      <Projects />
    ),
    Memory: (
      <ProjectFiles
        key={'@memory' + initialFile}
        initialFile={initialFile}
        item={{ name: 'Personal memory', id: '@memory', entries: data.memory }}
      />
    ),
    Chat: <Chat key={data.storage} app={state} opening={opening} />,
    Inputs: <Inputs />,
    Scheduled: <Scheduled app={state} />,
    Settings: <Settings app={state} />
  }
  return (
    <ctx.Provider value={state}>
      <div className={'shell ' + (collapsed ? 'fold' : '')}>
        <aside>
          <div className="traffic" />
          <div className="brand">
            <span>
              <Layers size={21} />
            </span>
            Proposer
          </div>
          {Object.entries(nav).map(([key, Icon], i) => (
            <React.Fragment key={key}>
              {(i === 0 || key === 'Scheduled') && <small>{i ? 'Configuration' : 'Workspace'}</small>}
              {key === 'Chat' ? (
                <ChatNav
                  app={state}
                  Icon={Icon}
                  opening={opening}
                  create={async () => {
                    if (!safeToLeave()) return
                    // Starting another chat also ends the one on screen, if it was never written to.
                    const previous =
                      page === 'Chat'
                        ? selectedChat({ threads: data.threads, storage: data.storage, project })
                        : null
                    starting(true)
                    await run('thread', { title: 'New chat' }, (id) => {
                      if (
                        previous?.id !== id &&
                        previous?.title === 'New chat' &&
                        !previous?.archived &&
                        !hasDraft(data.storage, previous.id)
                      )
                        run('thread', { drop: previous.id })
                      sessionStorage.setItem(data.storage, id)
                      open(null)
                      setPage('Chat')
                      select(id)
                    })
                    starting(false)
                  }}
                />
              ) : (
                <button className={page === key ? 'active' : ''} onClick={() => go(key)}>
                  <Icon />
                  {key}
                  {key === 'Inbox' && inboxCount > 0 && <b>{inboxCount}</b>}
                </button>
              )}
            </React.Fragment>
          ))}
          <div className="spacer" />
          {data.options.showMemory && <MemoryUsage />}
          <button className="account" onClick={() => open({ type: 'workspace' })}>
            <span className="avatar">
              <Database />
            </span>
            <div>
              {data.sample ? 'Sample workspace' : 'My workspace'}
              <sub>
                <i />
                Local
              </sub>
            </div>
            <ChevronDown />
          </button>
        </aside>
        <div className="body">
          <div className="bar">
            <button aria-label="Toggle sidebar" onClick={() => fold(!collapsed)}>
              <PanelLeft />
            </button>
            <span className="divider" />
            Workspace
            <ChevronRight size={14} />
            <button onClick={() => go(page)}>{page}</button>
            {current && (
              <>
                <ChevronRight />
                <strong>{current.name}</strong>
              </>
            )}
            <div className="spacer" />
            <button className="search" onClick={() => open({ type: 'search' })}>
              <Search />
              Search <kbd>⌘ K</kbd>
            </button>
            <button
              aria-label="Refresh"
              onClick={() => run('snapshot', {}, () => notify('Workspace refreshed'))}
            >
              <RefreshCw />
            </button>
          </div>
          <main>
            {page === 'Chat' ? (
              pages.Chat
            ) : (
              <article key={page + project}>
                <div className="heading">
                  <div>
                    <h1>{current?.name || { Memory: 'Personal memory' }[page] || page}</h1>
                    {page === 'Overview' && (
                      <p>
                        {new Date().toLocaleDateString('en-GB', {
                          weekday: 'long',
                          day: 'numeric',
                          month: 'long',
                          year: 'numeric'
                        })}
                      </p>
                    )}
                  </div>
                  {['Overview', 'To-do', 'Projects', 'Inputs'].includes(page) && (
                    <button
                      className="primary"
                      onClick={() =>
                        add(
                          page === 'Projects' && !current ? 'Project' : page === 'Inputs' ? 'Email' : 'Task'
                        )
                      }
                    >
                      <Plus />
                      {page === 'Overview'
                        ? 'New'
                        : page === 'Inputs'
                          ? 'Add input'
                          : page === 'Projects' && !current
                            ? 'New project'
                            : 'New task'}
                    </button>
                  )}
                  {page === 'Inbox' && approvalCount(data) > 0 && <DeclineAll />}
                </div>
                {pages[page]}
              </article>
            )}
          </main>
        </div>
      </div>
      {modal?.type === 'new' && <Create initial={modal.kind} />}
      {modal?.type === 'disclosure' && <DisclosureReview key={modal.item.token} item={modal.item} />}
      {modal?.type === 'review' && <Review op={modal.op} />}
      {modal?.type === 'trace' && <Trace key={modal.id} id={modal.id} />}
      {modal?.type === 'search' && <Find />}
      {modal?.type === 'workspace' && (
        <Modal title="Workspace">
          <p>
            {data.sample
              ? 'You’re exploring local examples. Your projects, settings and activity are stored separately.'
              : 'Your local workspace is active. Switch to try the examples without changing your files.'}
          </p>
          <button
            className="primary"
            onClick={() => {
              if (safeToLeave())
                run('switch', {}, () => {
                  open(null)
                  setPage('Overview')
                  select(null)
                })
            }}
          >
            Open {data.sample ? 'my' : 'sample'} workspace <ArrowRight />
          </button>
        </Modal>
      )}
      {toast && (
        <button className="toast" onClick={() => notify('')}>
          {toast}
          <X />
        </button>
      )}
    </ctx.Provider>
  )
}

function Section({ title, count, children, flat = false }) {
  const { go, page } = useApp()
  const destination = title === 'Approvals' ? 'Inbox' : title
  const Icon = nav[destination],
    home = page === 'Overview'
  return (
    <section className={flat ? 'flat' : 'panel'}>
      {home && (
        <header>
          <h2>
            <Icon />
            {title === 'Inputs' ? 'Recent inputs' : title}
            {count != null && <b>{count}</b>}
          </h2>
          <button className="quiet" onClick={() => go(destination)}>
            View all <ArrowRight size={14} />
          </button>
        </header>
      )}
      {children}
    </section>
  )
}
// Only render the host's restricted presentation tree. No HTML sink or guest events.
function widgetNode(node, key) {
  if (typeof node === 'string') return node
  return React.createElement(node.tag, { key, style: node.style }, ...node.children.map(widgetNode))
}

function WidgetViews({ views }) {
  const [index, select] = useState(0)
  return (
    <div className="widgetViews">
      {views.length > 1 && (
        <div className="widgetTabs">
          {views.map(({ label }, i) => (
            <button key={label} aria-pressed={index === i} onClick={() => select(i)}>
              {label}
            </button>
          ))}
        </div>
      )}
      <div className="widgetContent">{views[index].nodes.map(widgetNode)}</div>
    </div>
  )
}

function DisplayBody({ item }) {
  const max = Math.max(...(item.bars || []).map((bar) => bar.value))
  return (
    <>
      <p>{item.message}</p>
      {item.views?.length > 0 && <WidgetViews views={item.views} />}
      {item.bars?.map(({ label, value }, i) => (
        <div className="displayBar" key={i}>
          <span>{label}</span>
          <div>
            <i style={{ width: (max ? (value / max) * 100 : 0) + '%' }} />
          </div>
          <strong>{value.toLocaleString()}</strong>
        </div>
      ))}
    </>
  )
}

function DisplayItem({ item }) {
  const { open, run, name, events, go } = useApp()
  const { id, sourceId, title, project, at, read, columns, rows, expiresAt } = item
  const source = events.find((e) => e.id === sourceId)
  const viewSource = () =>
    source?.topic === 'chat.received' ? go('Chat', source.metadata.thread || 'main') : go('Chat', sourceId)
  const tile = item.tool === 'notify.draw'
  return (
    <div
      className={'briefing' + (tile ? ' panel widgetTile' : '')}
      style={tile ? { gridColumn: 'span ' + columns, gridRow: 'span ' + rows } : undefined}
    >
      <sub>
        {!tile && <strong>{read ? 'Notification' : 'Unread notification'} · </strong>}
        {name(project)} · {date(at)}
        {expiresAt && <> · Until {emailDate(expiresAt)}</>}
      </sub>
      <h3>{title}</h3>
      <div className="displayContent">
        <DisplayBody item={item} />
      </div>
      <div className="displayActions">
        <button className="quiet" onClick={() => run(tile ? 'dismissTile' : 'dismissMessage', { id })}>
          {item.ownerQuestion ? 'Ignore' : 'Dismiss'}
        </button>
        <button
          className={item.ownerQuestion ? 'secondary' : 'quiet'}
          onClick={() => {
            if (item.ownerQuestion && !read) run('readMessage', { id })
            viewSource()
          }}
        >
          {item.ownerQuestion ? 'Answer in chat' : 'View source chat'} <ArrowRight size={14} />
        </button>
      </div>
    </div>
  )
}

function InboxPage() {
  const app = useApp()
  const count = approvalCount(app)
  const notifications = app.messages.toSorted((a, b) => Number(a.read) - Number(b.read))
  if (!count && !notifications.length) return <Empty>All caught up.</Empty>
  return (
    <div className="stack">
      {count > 0 && (
        <div>
          <h2>
            Approvals <b>{count}</b>
          </h2>
          <Approvals />
        </div>
      )}
      {notifications.map((item) => (
        <DisplayItem key={item.id} item={item} />
      ))}
    </div>
  )
}

function Overview() {
  const { tiles: allTiles } = useApp()
  const [, tick] = useState(0)
  const now = Date.now()
  const tiles = allTiles.filter((item) => !item.expiresAt || Date.parse(item.expiresAt) > now)
  const next = Math.min(...tiles.filter((item) => item.expiresAt).map((item) => Date.parse(item.expiresAt)))
  useEffect(() => {
    if (!Number.isFinite(next)) return
    const timer = setTimeout(() => tick((n) => n + 1), Math.min(2147483647, Math.max(1, next - Date.now())))
    return () => clearTimeout(timer)
  }, [next, now])
  return (
    <div className="stack">
      {tiles.length > 0 && (
        <div className="grid widgetGrid">
          {tiles.map((item) => (
            <DisplayItem key={item.id} item={item} />
          ))}
        </div>
      )}
      <div className="grid">
        <Approvals />
        <Todos />
      </div>
      <Projects />
      <Inputs />
    </div>
  )
}
// The tray counts every owner decision: proposed actions, sender sharing and held text.
const heldTurns = (events) =>
  events.flatMap((e) => [e, ...e.commands]).filter((e) => e.state === 'disclosure')
const approvalCount = ({ pending, contactRequests, events }) =>
  pending.length + contactRequests.length + heldTurns(events).length
function DeclineAll() {
  const app = useApp()
  const count = approvalCount(app)
  return (
    <button
      className="secondary"
      onClick={() =>
        window.confirm(
          `Decline all ${count} pending approvals? Held text is declined unshared. Every rejection is journalled.`
        ) && app.run('declineAll')
      }
    >
      Decline all
    </button>
  )
}
function ContactApproval({ request: { event, address, domain, role } }) {
  const { run, go, page } = useApp()
  const [action, choose] = useState('')
  if (page === 'Overview')
    return (
      <button className="row" onClick={() => go('Inbox')}>
        <strong>Share sender with Proposer?</strong>
        <span className="grow">Input #{event}</span>View sender
      </button>
    )
  return (
    <div className="row contactReview">
      <div className="grow">
        <strong>
          {role ? `Share the ${domain} domain with Proposer?` : `Share ${address} with Proposer?`}
        </strong>
        <sub>
          {role
            ? `Proposer already sees this role username, with the domain coded, until the domain is shared. Applies across mailboxes. Senders can be forged.`
            : `Proposer sees this sender as username and domain codes until shared. Applies across mailboxes; domain access also recognises other senders at ${domain}. Senders can be forged.`}
        </sub>
      </div>
      <div className="contactControls">
        <select
          aria-label={'Disclosure for ' + address}
          value={action}
          onChange={(e) => choose(e.target.value)}
        >
          <option value="" disabled>
            Choose what to share
          </option>
          {role ? (
            <>
              <option value="domain">Share the {domain} domain</option>
              <option value="all">Whitelist all users from this domain</option>
            </>
          ) : (
            <>
              <option value="both">This address (and whitelist domain)</option>
              <option value="all">Whitelist all users from this domain</option>
            </>
          )}
        </select>
        <button className="primary" disabled={!action} onClick={() => run('contact', { event, action })}>
          Allow
        </button>
        <button className="secondary" onClick={() => run('contact', { event, action: 'decline' })}>
          Decline
        </button>
      </div>
    </div>
  )
}
function ApprovalRow({ info, icon, tone, review }) {
  return (
    <button className="row approval" onClick={review}>
      <Glyph icon={icon} tone={tone} />
      <div className="grow">
        <PipeReview pipe={info.pipe} compact />
        <strong>{info.request}</strong>
        <sub>
          <b>Triggered by</b> {info.trigger}
        </sub>
        <sub>
          <b>Because</b> {info.reason}
        </sub>
      </div>
      <span className="review">Review</span>
    </button>
  )
}

function Approvals() {
  const app = useApp()
  const { pending, contactRequests, events, open, page, run } = app
  const count = approvalCount(app)
  const held = heldTurns(events)
  const heldKey = held.map((e) => [e.id, e.steps.length ?? e.steps].join('/')).join(',')
  const [sharing, setSharing] = useState([])
  useEffect(() => {
    if (!heldKey) return
    let active = true
    run('disclosureRequests', {}, (rows) => {
      if (active) setSharing(rows)
    })
    return () => {
      active = false
    }
  }, [heldKey])
  const [details, setDetails] = useState([])
  const ids = contactRequests.map((r) => r.event).join(',')
  useEffect(() => {
    if (page !== 'Inbox' || !ids) return
    let active = true
    run('contactRequests', {}, (rows) => {
      if (active) setDetails(rows)
    })
    return () => {
      active = false
    }
  }, [page, ids])
  const requests =
    page === 'Overview'
      ? contactRequests.slice(0, Math.max(0, 2 - pending.length))
      : details.filter((row) => contactRequests.some((r) => r.event === row.event))
  return (
    <Section title="Approvals" count={count} flat={page !== 'Overview'}>
      {requests.map((request) => (
        <ContactApproval key={request.event} request={request} />
      ))}
      {!count && <Empty>All caught up. No decisions pending.</Empty>}
      {pending
        .slice()
        .reverse()
        .slice(0, page === 'Overview' ? 2 : undefined)
        .map((op) => (
          <ApprovalRow
            key={op.token}
            info={describeApproval(op, app)}
            icon={op.actor === 'dream' ? Moon : op.actor === 'pa' ? MessagesSquare : Plane}
            tone={op.actor === 'dream' ? 'purple' : 'blue'}
            review={() => open({ type: 'review', op })}
          />
        ))}
      {sharing
        .filter((item) => held.some((e) => e.id === item.id))
        .map((item) => {
          const info = describeDisclosure(item, app)
          return (
            <ApprovalRow
              key={item.token}
              info={info}
              icon={topics[info.source?.topic]?.icon || Activity}
              tone="amber"
              review={() => open({ type: 'disclosure', item })}
            />
          )
        })}
    </Section>
  )
}
function Todos() {
  const { items, all, page, run, projects, events, open } = useApp()
  const [done, show] = useState(false),
    home = page === 'Overview'
  const available = new Map(events.map((event) => [event.id, event.id]))
  for (const event of events)
    for (const step of event.steps) if (step.child) available.set(step.child, event.id)
  const list = home ? items.slice(0, 3) : done ? all.filter((t) => t.done) : items
  return (
    <Section title="To-do" count={items.length}>
      {!home && (
        <header>
          <h2>
            {list.length} {done ? 'completed' : 'open'}
          </h2>
          <button onClick={() => show(!done)}>Show {done ? 'open' : 'completed'}</button>
        </header>
      )}
      {!list.length && <Empty>No {done ? 'completed' : 'open'} tasks.</Empty>}
      {list.map(({ p, n, text, done, input }) => (
        <div className="task row" key={p.id + n}>
          <button
            className="taskToggle"
            onClick={() => {
              const base = p.docs['TASKS.md'],
                lines = base.split('\n')
              lines[n] = lines[n].replace(/^- \[.\]/, done ? '- [ ]' : '- [x]')
              run('save', { id: p.id, file: 'TASKS.md', base, after: lines.join('\n') })
            }}
          >
            <span className={'checkbox ' + (done ? 'checked' : '')}>{done && <Check size={13} />}</span>
            <span className="grow">{text}</span>
          </button>
          {available.has(input) && (
            <button className="taskSource" onClick={() => open({ type: 'trace', id: available.get(input) })}>
              Input #{available.get(input)} <ArrowUpRight />
            </button>
          )}
          <Tag tone={['purple', 'green', 'amber'][projects.indexOf(p) % 3]}>{p.name}</Tag>
        </div>
      ))}
    </Section>
  )
}
function Projects() {
  const { projects, go, page } = useApp()
  return (
    <Section title="Projects" flat>
      <div className="gallery">
        {projects
          .filter((p) => p.id !== '@memory')
          .slice(0, page === 'Overview' ? 3 : undefined)
          .map((p, i) => {
            const list = tasks(p),
              done = list.filter((t) => t.done).length
            return (
              <button className="card" key={p.id} onClick={() => go('Projects', p.id)}>
                <Landscape theme={i} />
                <div>
                  <strong>
                    {p.name}
                    <ChevronRight />
                  </strong>
                  <sub>
                    {list.length - done} open {list.length - done === 1 ? 'task' : 'tasks'}
                    <span className="spacer" />
                    {p.entries.filter((e) => !e.folder).length}{' '}
                    {p.entries.filter((e) => !e.folder).length === 1 ? 'file' : 'files'}
                  </sub>
                  <div className={'track color' + (i % 3)}>
                    <div style={{ width: (100 * done) / (list.length || 1) + '%' }} />
                  </div>
                </div>
              </button>
            )
          })}
      </div>
    </Section>
  )
}
function Inputs() {
  const { events, page, open, status } = useApp()
  const [filter, set] = useState('')
  const [shown, count] = useState(60)
  const sentinel = useRef(null)
  const home = page === 'Overview'
  const list = events.filter((e) => !filter || e.topic === filter).slice(0, home ? 4 : undefined)
  useEffect(() => {
    if (home || !sentinel.current) return
    const observer = new IntersectionObserver((entries) => {
      if (entries.some((entry) => entry.isIntersecting)) count((n) => n + 60)
    })
    observer.observe(sentinel.current)
    return () => observer.disconnect()
  }, [home, shown, list.length])
  const visible = home ? list : list.slice(0, shown)
  return (
    <Section title="Inputs" flat={!home}>
      {!home && (
        <header>
          <h2>Event history</h2>
          <select value={filter} onChange={(e) => set(e.target.value)}>
            <option value="">All sources</option>
            {Object.entries(topics).map(([id, { label }]) => (
              <option key={id} value={id}>
                {label}
              </option>
            ))}
          </select>
        </header>
      )}
      {!list.length && <Empty>No matching inputs yet.</Empty>}
      {!home && list.length > visible.length && (
        <sub className="muted">
          Showing {visible.length} of {list.length} inputs · scroll for older
        </sub>
      )}
      {visible.map((e) => {
        const hint = e.steps.findLast((s) => s.question?.type === 'hint')?.answer
        const wait = e.state === 'waiting' && status.find((s) => s.id === e.metadata.connection)
        const search = e.steps.some((s) => searchTools.includes(s.selected?.tool))
        const action =
          (search && e.steps.some((s) => s.resultInput) && 'Search result saved') ||
          (search && ['failed', 'uncertain'].includes(e.action) && 'Search failed') ||
          ((e.state === 'failed' || e.action === 'failed' || e.commands.some((c) => c.state === 'failed')) &&
            'Error') ||
          (e.commands.some((c) => c.state === 'disclosure') && 'Review disclosure') ||
          (e.state === 'no_action_needed' && 'No action needed') ||
          (e.state === 'disclosure' && 'Review disclosure') ||
          (e.state === 'waiting' && 'Waiting') ||
          e.action ||
          (e.steps.some((s) => s.reply) ? 'answered' : '') ||
          e.steps.find((s) => s.outcome)?.outcome ||
          e.state
        return (
          <button className="row input" key={e.id} onClick={() => open({ type: 'trace', id: e.id })}>
            <Glyph icon={topics[e.topic]?.icon || Activity} tone={hint ? 'blue' : 'purple'} />
            <strong>
              {e.topic === 'plugin.input'
                ? e.metadata.change === 'result'
                  ? 'Tool result'
                  : plugins[e.metadata.source]?.trigger?.label || 'Tool input'
                : topics[e.topic]?.label || e.topic}
            </strong>
            {e.hasDraft === 1 && <Tag tone="blue">Email draft</Tag>}
            <span className="grow muted">
              {e.metadata.name ||
                e.metadata.connection ||
                hint ||
                e.metadata.file ||
                e.metadata.text ||
                (e.metadata.manual ? 'Manual' : 'Scheduled')}
            </span>
            <Tag
              tone={
                action === 'Error'
                  ? 'red'
                  : wait?.deadline || ['pending', 'Review disclosure'].includes(action)
                    ? 'amber'
                    : action === 'executed' || action === 'done' || action === 'No action needed'
                      ? 'green'
                      : ''
              }
            >
              {action !== 'Error' && wait?.deadline ? (
                <Waiting deadline={wait.deadline} />
              ) : action === 'pending' ? (
                'Pending review'
              ) : (
                action
              )}
            </Tag>
            <time>{date(e.created)}</time>
            <ChevronRight />
          </button>
        )
      })}
      {!home && list.length > visible.length && <div ref={sentinel} className="sentinel" />}
    </Section>
  )
}

function Create({ initial }) {
  const { projects, project, go, run, open, options, notify } = useApp()
  const [kind, set] = useState(initial),
    [id, target] = useState(project || projects[0].id)
  const submit = (e) => {
    e.preventDefault()
    const fields = Object.fromEntries(new FormData(e.target))
    const title = fields.title?.trim()
    if (kind === 'Email') return run('email', fields, (id) => open({ type: 'trace', id }))
    if (!title) return notify('Enter a title')
    if (kind === 'Project') return run('create', { title }, (id) => go('Projects', id))
    const base = projects.find((p) => p.id === id).docs['TASKS.md']
    run(
      'save',
      {
        id,
        file: 'TASKS.md',
        base,
        after: base + (base && !base.endsWith('\n') ? '\n' : '') + '- [ ] ' + title + '\n'
      },
      () => {
        open(null)
        notify('Task created')
      }
    )
  }
  return (
    <Modal title="New item">
      <div className="tabs">
        {['Task', 'Project', 'Email'].map((k) => (
          <button key={k} className={kind === k ? 'active' : ''} onClick={() => set(k)}>
            {k}
          </button>
        ))}
      </div>
      <form className="stack" key={kind} onSubmit={submit}>
        {kind === 'Email' ? (
          <>
            <p>Local test input. Try an invoice, reminder, delivery or meeting request.</p>
            <label>
              From
              <input type="email" name="from" defaultValue="travel@example.test" required />
            </label>
            <label>
              Message
              <textarea name="body" defaultValue="Please review this invoice." required maxLength={65536} />
            </label>
          </>
        ) : (
          <label>
            {kind} title
            <input name="title" autoFocus required maxLength={kind === 'Task' ? 200 : 56} />
          </label>
        )}
        {kind === 'Task' && (
          <label>
            Project
            <select value={id} onChange={(e) => target(e.target.value)}>
              {projects.map((p) => (
                <option key={p.id} value={p.id}>
                  {p.name}
                </option>
              ))}
            </select>
          </label>
        )}
        <button disabled={kind === 'Email' && !options.email} className="primary">
          {kind === 'Email'
            ? options.email
              ? 'Process input'
              : 'Email disabled in Settings'
            : 'Create ' + kind.toLowerCase()}
        </button>
      </form>
    </Modal>
  )
}
function ApprovalLinks({ info, input, origin }) {
  const { go, open } = useApp()
  const { source, thread } = info
  const view = (chat) => (chat ? go('Chat', origin) : open({ type: 'trace', id: input }))
  const hasChat = [
    'email.received',
    'plugin.input',
    'calendar.changed',
    'file.changed',
    'dream.run',
    'task.due'
  ].includes(source?.topic)
  return (
    <div className="approvalLinks">
      <button className="secondary" onClick={() => view(false)}>
        View input <ArrowUpRight />
      </button>
      {source?.topic === 'chat.received' && thread ? (
        <button className="secondary" onClick={() => go('Chat', thread.id)}>
          View chat <MessagesSquare />
        </button>
      ) : (
        hasChat && (
          <button className="secondary" onClick={() => view(true)}>
            View chat <MessagesSquare />
          </button>
        )
      )}
    </div>
  )
}

function DisclosureReview({ item }) {
  const app = useApp()
  const { run, open, notify, events } = app
  const info = describeDisclosure(item, app)
  const [answer, setAnswer] = useState()
  const [busy, setBusy] = useState(false)
  const pending = heldTurns(events).find((e) => e.id === item.id)
  useEffect(() => {
    run('trace', { id: item.id }, (trace) =>
      setAnswer(trace.disclosures.find((d) => d.token === item.token) || null)
    )
  }, [pending?.steps?.length ?? pending?.steps])
  const decide = (approve) => {
    setBusy(true)
    run(
      'disclose',
      { id: item.id, token: item.token, approve },
      () => {
        open(null)
        notify(approve ? 'Shared with the requesting model' : 'Rejected without sharing')
      },
      (message) => {
        setBusy(false)
        notify(message)
      }
    )
  }
  if (!pending || answer === null)
    return <Modal title="Request closed">This request is no longer pending.</Modal>
  return (
    <Modal title={info.title} wide>
      <PipeReview pipe={info.pipe} />
      <div className="approvalInfo">
        <div>
          <b>Triggered by</b> {info.trigger}
        </div>
        <div>
          <b>Why</b> {info.reason}
        </div>
        <ApprovalLinks info={info} input={item.inputId || item.origin} origin={item.origin} />
      </div>
      {!answer ? (
        <p>Loading request…</p>
      ) : (
        <>
          <h4>{answer.field === 'full' ? 'Entire reader input' : 'Exact text to share'}</h4>
          <DisclosurePreview item={answer} className="sharingPreview" />
          <p>
            <b>Share with</b> {answer.destination}
          </p>
          <p>
            {answer.inputId && (answer.canSummarize || answer.type === 'summary')
              ? 'The same models can also reuse this answer as a summary in future searches.'
              : 'This text will be shared for this review.'}{' '}
            Approval allows no file edits. Reject to keep the text private.
          </p>
          <footer>
            <span className="spacer" />
            <button className="secondary" disabled={busy} onClick={() => decide(false)}>
              Reject
            </button>
            <button className="primary" disabled={busy} onClick={() => decide(true)}>
              <Check />
              Approve
            </button>
          </footer>
        </>
      )}
    </Modal>
  )
}

function Review({ op: selected }) {
  const app = useApp()
  const { run, open, notify, pending } = app
  const op = pending.find((p) => p.token === selected.token)
  if (!op) return <Modal title="Request closed">This request is no longer pending.</Modal>
  const info = describeApproval(op, app)
  const { destination, trigger, reason, title } = info
  const decide = (approve) =>
    run('review', { token: op.token, approve }, (state) => {
      open(null)
      notify(
        {
          executed: 'Completed',
          queued: 'Approved for this call',
          pending: 'Search failed. Review the alternate provider in Approvals.',
          uncertain: 'Delivery uncertain. Check the destination before trying again.',
          failed: searchTools.includes(op.call.tool)
            ? 'Search failed. Open Input history for details.'
            : op.call.tool === 'notify.draw'
              ? 'Widget verification failed. Nothing was published.'
              : 'Output failed. Check Inputs.',
          rejected: 'Rejected',
          closed: 'Request already closed or replaced. Check the latest chat.',
          blocked: 'Blocked by current settings',
          conflict: 'File changed. Request closed without writing.'
        }[state] || state
      )
    })
  return (
    <Modal title={title} wide>
      <PipeReview pipe={info.pipe} />
      <div className="approvalInfo">
        <code>{destination}</code>
        <div>
          <b>Triggered by</b> {trigger}
        </div>
        <div>
          <b>Why</b> {reason}
        </div>
        <ApprovalLinks info={info} input={op.input} origin={op.input} />
      </div>
      <h4>
        {op.inspection
          ? 'Tool request · result shared with the model'
          : op.call.script
            ? 'Widget program · verified after approval'
            : op.wait || op.external || op.call.tool.startsWith('notify.')
              ? 'Exact output'
              : 'Proposed changes'}
      </h4>
      {op.call.tool.startsWith('notify.') ? (
        <div className="briefing">
          {op.call.columns && (
            <sub>
              Update Overview tile · {op.call.columns} × {op.call.rows} · Until {emailDate(op.call.expiresAt)}
            </sub>
          )}
          {op.call.html && <pre>{op.call.html}</pre>}
          {op.call.script && (
            <>
              <p>Run isolated JavaScript once per view. Only verified content appears on your devices.</p>
              {op.call.tabs && <p>Views · {op.call.tabs.join(' / ')}</p>}
              <pre>{op.call.script}</pre>
            </>
          )}
          <DisplayBody item={op.call} />
        </div>
      ) : op.wait || op.external || op.inspection ? (
        <CallFields call={op.call} />
      ) : op.call.tool === 'schedules.create' ? (
        <ScheduleChange op={op} name={app.name} />
      ) : (
        <FileChanges op={op} />
      )}
      <details>
        <summary>Exact parameters and approval ID</summary>
        <pre>
          {JSON.stringify(
            op.call.tool === 'schedules.create' ? { call: op.call, token: op.token } : op,
            null,
            2
          )}
        </pre>
      </details>
      <footer>
        <code>{op.call.tool}</code>
        <span className="spacer" />
        <button className="secondary" onClick={() => decide(false)}>
          Reject
        </button>
        {op.stale ? (
          <p>This request is no longer available for approval.</p>
        ) : (
          <button className="primary" onClick={() => decide(true)}>
            <Check />
            Approve
          </button>
        )}
      </footer>
    </Modal>
  )
}
function SearchPreview({ op }) {
  const { run, notify } = useApp()
  const [active, setActive] = useState(false)
  const [image, setImage] = useState('')
  const [saved, setSaved] = useState()
  const token = op.token
  const control = (action, done) => run('searchWindow', { token, action }, done)
  // Close even if the history is dismissed while the start request is in flight.
  useEffect(
    () => () => {
      window.owner.request('searchWindow', { token, action: 'close' }).catch(() => {})
    },
    [token]
  )
  useEffect(() => {
    if (!active) return
    let stopped = false,
      timer
    const refresh = () =>
      control('preview', (frame) => {
        if (stopped) return
        if (frame === false) return setActive(false)
        setImage(frame)
        timer = setTimeout(refresh, 1500)
      })
    refresh()
    return () => {
      stopped = true
      clearTimeout(timer)
      control('close')
    }
  }, [active, token])
  return (
    <section className="searchPreview">
      <strong>DuckDuckGo · Temporary browser</strong>
      <p>{op.call.query}</p>
      {saved ? (
        <p>Page text saved as Input #{saved}. Ask the PA to read that input.</p>
      ) : active ? (
        <>
          {image ? (
            <button className="searchFrame" onClick={() => control('show')}>
              <img src={image} alt="Open the live DuckDuckGo window" />
            </button>
          ) : (
            <p>Loading preview…</p>
          )}
          <p>
            Only DuckDuckGo pages open here. Saving sends the page text to quarantine. Closing discards the
            session.
          </p>
          <div>
            <button className="primary" onClick={() => control('show')}>
              Take control
            </button>
            <button
              disabled={!image}
              onClick={() =>
                control('save', (id) => {
                  setActive(false)
                  if (id) {
                    setSaved(id)
                    notify('Saved as Input #' + id)
                  }
                })
              }
            >
              Save page as input
            </button>
            <button onClick={() => setActive(false)}>Close browser</button>
          </div>
        </>
      ) : (
        <>
          <p>
            Send this query again in a separate Chromium window. You can interact with the search and save
            page text.
          </p>
          <button
            className="secondary"
            onClick={() => {
              setImage('')
              control('start', setActive)
            }}
          >
            Open in temporary browser
          </button>
        </>
      )}
    </section>
  )
}

function Trace({ id }) {
  const app = useApp()
  const { run, pending, events } = app
  const event = events.find((e) => e.id === id) || events.flatMap((e) => e.commands).find((e) => e.id === id)
  const runId = event?.metadata?.runId
  const updated = JSON.stringify(
    runId
      ? events
          .filter((e) => e.metadata.runId === runId)
          .map((e) => [e.id, e.state, e.steps.length, e.commands])
      : [event?.steps.length ?? event?.steps, event?.commands]
  )
  const worker = event?.topic === 'task.due' ? 'Schedule' : event?.topic === 'dream.run' ? 'Dreamer' : null
  const decide = (token, approve) => run('disclose', { id, token, approve })
  const [trace, set] = useState(),
    [raw, reveal] = useState()
  useEffect(() => {
    run('trace', { id }, set)
  }, [id, updated, event?.state, event?.work?.waitingForProvider])
  useEffect(() => {
    // Show the original input at the top. It is fetched per view for the owner and never enters events or logs.
    if (trace?.signals && ['email.received', 'file.changed'].includes(trace.event.topic) && raw === undefined)
      run('raw', { id }, reveal)
  }, [trace, id])
  const wait = event?.state === 'waiting' && app.status.find((s) => s.id === event.metadata.connection)
  const pendingFor = (turn) =>
    pending.find(
      (p) =>
        p.event === turn.event.id ||
        turn.children.some((c) => c.topic === 'proposal.requested' && c.id === p.event)
    )
  const op = trace && pendingFor(trace)
  const file = trace?.event?.topic === 'file.changed' && raw
  const mail = trace?.event?.topic === 'email.received' && raw ? mailParts(raw) : null
  return (
    <Modal title={'Input #' + id} wide>
      {trace && (
        <>
          <h3>
            {file?.content !== undefined
              ? 'Text file ' + (file.change === 'changed' ? 'update' : file.change)
              : topics[trace.event.topic]?.label || trace.event.topic}{' '}
            · {date(trace.event.created)}
          </h3>
          {['proposer.command', 'proposal.requested'].includes(trace.event.topic) && (
            <button onClick={() => app.open({ type: 'trace', id: trace.event.parent })}>
              View input #{trace.event.parent}
            </button>
          )}
          {(worker ||
            (trace.signals &&
              ['email.received', 'file.changed', 'plugin.input', 'calendar.changed'].includes(
                trace.event.topic
              ))) && (
            <button className="secondary jumpApproval" onClick={() => app.go('Chat', id)}>
              <MessagesSquare />
              View {worker || 'Proposer'} chat
            </button>
          )}
          {trace.disclosures?.length > 0 && (
            <button
              className="secondary jumpApproval"
              onClick={(e) =>
                e.currentTarget
                  .closest('.modal')
                  .querySelector('.discloseStep')
                  .scrollIntoView({ block: 'center' })
              }
            >
              Review disclosure ({trace.disclosures.length}) <ChevronDown />
            </button>
          )}
          {file && (
            <section className="fileInput">
              <strong>{file.path || file.body}</strong>
              <p>
                {JSON.parse(trace.event.metadata).name} · {file.change} ·{' '}
                {file.modified
                  ? (file.change === 'removed' ? 'Last modified ' : 'Modified ') + emailDate(file.modified)
                  : 'Modification time unavailable'}
              </p>
              <details>
                <summary>See more · File diff</summary>
                {file.diff ? (
                  <Changes diff={file.diff} content={file.change === 'removed' ? undefined : file.content} />
                ) : (
                  <p>{file.diffUnavailable || 'No snapshot was recorded for this input.'}</p>
                )}
                {file.content !== undefined && (
                  <>
                    <h4>
                      {file.change === 'removed' ? 'Last file before removal' : 'Full file at capture'} ·
                      untrusted
                    </h4>
                    <pre>{file.content}</pre>
                  </>
                )}
              </details>
            </section>
          )}
          {trace.drafts?.map((draft) => (
            <section className="mailOverview" key={draft.event + '/' + draft.round}>
              <h4>Email draft · owner only · unsent</h4>
              <p>Prepared by the reader for #{draft.event}. Check the text before copying it.</p>
              <strong>{draft.subject}</strong>
              <pre>{draft.body}</pre>
            </section>
          ))}
          {mail && (
            <>
              <div className="mailOverview">
                <h4>Untrusted original · owner only</h4>
                <p>
                  <strong>Subject: </strong>
                  {mail.subject || '(none)'}
                </p>
                <p>
                  <strong>To: </strong>
                  {mail.to || '(unknown)'}
                  <br />
                  <strong>From: </strong>
                  {mail.from || '(unknown)'}
                  <br />
                  <strong>Date: </strong>
                  {mail.date && !Number.isNaN(Date.parse(mail.date))
                    ? emailDate(mail.date)
                    : date(trace.event.created) + ' · received'}
                </p>
                <details open={mail.text.length < 240}>
                  <summary>Original message</summary>
                  <pre>{mail.text}</pre>
                </details>
              </div>
            </>
          )}
          <details>
            <summary>Start details</summary>
            <pre>
              {JSON.stringify(
                trace.steps.filter((s) => s.reader || s.outcome?.endsWith('review queued')),
                null,
                2
              )}
            </pre>
            <pre>{JSON.stringify(JSON.parse(trace.event.metadata), null, 2)}</pre>
          </details>
          {['plugin.input', 'calendar.changed'].includes(trace.event.topic) &&
            (raw ? (
              <>
                <h4>Untrusted original · owner only</h4>
                <pre>{(raw.from || '') + '\n' + raw.body}</pre>
                <button onClick={() => reveal(null)}>Hide original</button>
              </>
            ) : (
              <button className="secondary" onClick={() => run('raw', { id }, reveal)}>
                Inspect original input
              </button>
            ))}
          {trace.operations
            .filter(
              (op) => op.call.tool === 'browser.duckduckgo' && ['uncertain', 'failed'].includes(op.state)
            )
            .map((op) => (
              <SearchPreview key={op.token} op={op} />
            ))}
          <Timeline
            app={app}
            trace={trace}
            retry={() => run('retryReview', { id })}
            decide={decide}
            deadline={wait?.deadline}
          />
          {trace.commands.map((turn) =>
            turn.steps
              .filter(isReviewFailure)
              .map((step, i) => (
                <ReviewFailure
                  key={turn.event.id + '-' + i}
                  trace={turn}
                  step={step}
                  retry={() => run('retryReview', { id: turn.event.id })}
                />
              ))
          )}
          {trace.commands.map((turn) => (
            <button key={turn.event.id} className="row" onClick={() => app.go('Chat', id)}>
              <MessagesSquare />
              Command #{turn.event.id} · {JSON.parse(turn.event.metadata).ownerCommand.slice(0, 80)} ·{' '}
              {turn.event.state}
            </button>
          ))}
          {trace.children
            .filter((c) => c.topic !== 'proposer.command')
            .map((c) => (
              <p key={c.id}>
                #{c.id} · {c.topic} · {JSON.parse(c.metadata).file}
              </p>
            ))}
          {trace.version && (
            <details>
              <summary>File change · {trace.version.file}</summary>
              <h4>Before</h4>
              <pre>{trace.version.before || '(empty)'}</pre>
              <h4>After</h4>
              <pre>{trace.version.after}</pre>
            </details>
          )}
          {op && (
            <footer>
              <button className="primary" onClick={() => app.open({ type: 'review', op })}>
                Review change
              </button>
            </footer>
          )}
        </>
      )}
    </Modal>
  )
}
function inlineMd(text, prefix) {
  const out = []
  const re = /(`[^`]+`)|(\*\*[^*]+\*\*)|(\*[^*]+\*)|(~~[^~]+~~)|(\[[^\]\n]+\]\([^)\s]+\))/g
  let at = 0,
    key = 0
  for (const m of text.matchAll(re)) {
    if (m.index > at) out.push(text.slice(at, m.index))
    const tok = m[0]
    if (tok.startsWith('`')) out.push(<code key={prefix + key++}>{tok.slice(1, -1)}</code>)
    else if (tok.startsWith('**')) out.push(<strong key={prefix + key++}>{tok.slice(2, -2)}</strong>)
    else if (tok.startsWith('~~')) out.push(<s key={prefix + key++}>{tok.slice(2, -2)}</s>)
    else if (tok.startsWith('*')) out.push(<em key={prefix + key++}>{tok.slice(1, -1)}</em>)
    else {
      const label = tok.slice(1, tok.indexOf(']'))
      const url = tok.slice(tok.indexOf('](') + 2, -1)
      out.push(
        /^https?:\/\//i.test(url) ? (
          <a key={prefix + key++} href={url} target="_blank" rel="noreferrer noopener">
            {label}
          </a>
        ) : (
          <span key={prefix + key++} className="mdLink" data-url={url}>
            {label}
          </span>
        )
      )
    }
    at = m.index + tok.length
  }
  if (at < text.length) out.push(text.slice(at))
  return out
}
// Only serialise the inline elements emitted by inlineMd. The browser handles
// selection and undo, and plaintext-only keeps pasted markup out of the DOM.
function markdownText(node) {
  if (node.nodeType === Node.TEXT_NODE) return node.data
  if (node.nodeName === 'BR') return node.nextSibling ? '\n' : ''
  const body = Array.from(node.childNodes, markdownText).join('')
  if (!body || node.nodeType === Node.DOCUMENT_FRAGMENT_NODE) return body
  const marker = { STRONG: '**', EM: '*', S: '~~', CODE: '`' }[node.nodeName]
  if (marker) return marker + body + marker
  const url = node.getAttribute('href') ?? node.dataset?.url
  return url ? '[' + body + '](' + url + ')' : body
}

function Markdown({ text, change }) {
  // Keep React's view of the focused block stable while the browser edits it.
  // Each keystroke still updates the draft shared with the full source editor.
  const [snapshot, freeze] = useState(null)
  const root = useRef(null)
  const pending = useRef(null)
  // Restore the caret after Markdown parsing replaces the completed line's DOM.
  React.useLayoutEffect(() => {
    if (!pending.current) return
    const { line, end } = pending.current
    pending.current = null
    const field = root.current.querySelector('[data-line="' + line + '"]')
    if (!field) return
    field.focus()
    const range = document.createRange()
    range.selectNodeContents(field)
    range.collapse(!end)
    const selection = window.getSelection()
    selection.removeAllRanges()
    selection.addRange(range)
    field.scrollIntoView({ block: 'nearest' })
  })
  const lines = (snapshot ?? text).split('\n')
  const blocks = []
  const blockKey = (start, end) => start + '/' + lines.slice(start, end).join('\n')
  const replace = (start, end, value) => {
    const next = lines.slice()
    next.splice(start, end - start, value)
    change(next.join('\n'))
  }
  const editable = (start, end, format = (value) => value) => ({
    'data-line': start,
    contentEditable: 'plaintext-only',
    suppressContentEditableWarning: true,
    className: 'liveText',
    role: 'textbox',
    'aria-label': 'Markdown block',
    onFocus: () => freeze(text),
    onBlur: () => freeze(null),
    onKeyDown: (e) => {
      const field = e.currentTarget
      if (e.key === 'Escape') return field.blur()
      if (e.nativeEvent.isComposing || field.tagName === 'CODE' || e.shiftKey) return
      const selection = window.getSelection()
      if (!selection.rangeCount) return
      const range = selection.getRangeAt(0)
      if (e.key === 'Enter') {
        e.preventDefault()
        // Clone both sides so splitting a formatted run keeps its delimiters.
        const left = document.createRange()
        left.selectNodeContents(field)
        const right = left.cloneRange()
        left.setEnd(range.startContainer, range.startOffset)
        right.setStart(range.endContainer, range.endOffset)
        const before = format(markdownText(left.cloneContents()))
        const after = markdownText(right.cloneContents())
        // The source to the left may match the original line even though the
        // browser DOM has extra typed text. Reset that node before React reuses it.
        if (before === lines.slice(start, end).join('\n')) {
          right.setStart(range.startContainer, range.startOffset)
          right.deleteContents()
        }
        pending.current = { line: start + before.split('\n').length }
        freeze(null)
        replace(start, end, before + '\n' + after)
      } else if (e.key === 'Backspace' && start && !field.textContent && field.tagName === 'P') {
        e.preventDefault()
        pending.current = { line: start - 1, end: true }
        freeze(null)
        const next = lines.slice()
        next.splice(start, end - start)
        change(next.join('\n'))
      } else if (selection.isCollapsed && (e.key === 'ArrowUp' || e.key === 'ArrowDown')) {
        const up = e.key === 'ArrowUp'
        const caret = range.getBoundingClientRect()
        const box = field.getBoundingClientRect()
        const height = parseFloat(getComputedStyle(field).lineHeight)
        if (caret.height && (up ? caret.top - box.top : box.bottom - caret.bottom) >= height) return
        const target = up ? start - 1 : end
        if (!root.current.querySelector('[data-line="' + target + '"]')) return
        e.preventDefault()
        pending.current = { line: target, end: up }
        field.blur()
      }
    },
    onInput: (e) => {
      const field = e.currentTarget
      const value = format(markdownText(field))
      // Keep the editing node and caret alive as a task becomes ordinary text.
      if (field.parentElement.classList.contains('checkItem'))
        field.toggleAttribute('data-plain', !list.exec(value)?.[3])
      replace(start, end, value)
    }
  })
  // Incomplete task markers stay literal so the dash is still editable.
  const list = /^(\s*([-*+]|\d+[.)])\s+(\[[ xX]\](?:\s+|$)|(?!\s*\[[ xX]?\])))(.*)$/
  let i = 0
  while (i < lines.length) {
    const start = i
    const line = lines[i++]
    const head = /^(#{1,6})(\s+)(.*)$/.exec(line)
    const item = list.exec(line)
    if (/^\s*```/.test(line)) {
      const body = []
      while (i < lines.length && !/^\s*```/.test(lines[i])) body.push(lines[i++])
      const end = i
      if (i < lines.length) i++
      blocks.push(
        <pre key={blockKey(start, i)}>
          <code {...editable(start + 1, end)}>{body.join('\n')}</code>
        </pre>
      )
    } else if (head) {
      const Tag = 'h' + head[1].length
      blocks.push(
        <Tag key={blockKey(start, i)} {...editable(start, i, (value) => head[1] + head[2] + value)}>
          {inlineMd(head[3], 'h' + start)}
        </Tag>
      )
    } else if (/^\s*(?:-{3,}|\*{3,})\s*$/.test(line)) {
      blocks.push(<hr key={start} />)
    } else if (/^\s*>/.test(line)) {
      while (i < lines.length && /^\s*>/.test(lines[i])) i++
      const quoted = lines.slice(start, i)
      const prefixes = quoted.map((l) => l.match(/^\s*>\s?/)[0])
      blocks.push(
        <blockquote
          key={blockKey(start, i)}
          {...editable(start, i, (value) =>
            value
              .split('\n')
              .map((l, n) => (prefixes[n] ?? '> ') + l)
              .join('\n')
          )}
        >
          {inlineMd(quoted.map((l, n) => l.slice(prefixes[n].length)).join('\n'), 'q' + start)}
        </blockquote>
      )
    } else if (item) {
      const List = /^\d/.test(item[2]) ? 'ol' : 'ul'
      const items = []
      i = start
      while (i < lines.length && list.test(lines[i])) {
        const n = i++
        const [, prefix, , mark, body] = list.exec(lines[n])
        items.push(
          <li key={blockKey(n, n + 1)} className={mark ? 'checkItem' : ''}>
            {mark && (
              <input
                type="checkbox"
                aria-label={body || 'Task'}
                checked={/[xX]/.test(mark)}
                onChange={(e) =>
                  replace(n, n + 1, lines[n].replace(/\[[ xX]\]/, e.target.checked ? '[x]' : '[ ]'))
                }
              />
            )}
            <span {...editable(n, n + 1, (value) => (mark ? value : prefix + value))}>
              {mark && <span className="taskMarkerSource">{prefix}</span>}
              {inlineMd(body, 'li' + n)}
            </span>
          </li>
        )
      }
      blocks.push(<List key={start}>{items}</List>)
    } else {
      blocks.push(
        <p key={blockKey(start, i)} {...editable(start, i)}>
          {inlineMd(line, 'p' + start)}
        </p>
      )
    }
  }
  return (
    <div ref={root} className="md">
      {blocks}
    </div>
  )
}
function fileHint(id, file) {
  if (file === 'TASKS.md')
    return 'Manage open and completed tasks here or in To-do. Dreamer can review open tasks and suggest next steps.'
  if (file === 'PROJECT.md')
    return 'Describe what belongs here so Proposer can route new work. You maintain this description.'
  if (id !== '@memory') return
  switch (file) {
    case 'AGENT.md':
      return 'You set standing instructions here, including how the assistant should use memory.'
    case 'SOUL.md':
      return 'You set the assistant’s tone and style here. Add examples of how you like it to respond.'
    case 'USER.md':
      return 'Your profile and preferences. You can edit them directly, and Dreamer can update them with permission.'
    case 'MEMORY.md':
      return 'Key facts and links to detailed notes. Dreamer can maintain this file with permission. You can edit it anytime.'
  }
}

function SoulSetup({ dirty }) {
  const app = useApp()
  const { run, go, storage, reflections: reviews, options, connections } = app
  const setup = () =>
    run('thread', { title: 'New chat' }, (id) => {
      setupDraft(storage, id)
      sessionStorage.setItem(storage, id)
      go('Chat', id)
    })
  return (
    <div>
      <button disabled={dirty || !options.chat} onClick={setup}>
        Set up with PA
      </button>
      {dirty
        ? ' Save or discard your edits first.'
        : !options.chat
          ? ' Enable PA chat first.'
          : !activeModels(connections).chat
            ? ' Enable a regular chat model in Settings before sending the draft.'
            : ' Explore your goals and how your PA can help.'}
      {reviews.length > 0 && (
        <details style={{ maxHeight: '30vh', overflow: 'auto', overflowWrap: 'anywhere' }}>
          <summary>Reflections ({reviews.length})</summary>
          {reviews.map((r) => (
            <div key={r.id}>
              <strong>
                {r.role} · #{r.id}
              </strong>
              <Reflection report={r} app={app} />
            </div>
          ))}
        </details>
      )}
    </div>
  )
}

function Editor({ item, onSave }) {
  const { run, notify } = useApp()
  const [file] = useState(Object.keys(item.docs)[0]),
    [draft, edit] = useState(),
    [history, show] = useState(),
    [mode, mark] = useState('read')
  const hint = fileHint(item.id, file)
  const base = item.docs[file]
  const text = draft?.text ?? base
  const change = (value) => edit({ base: draft?.base ?? base, text: value })
  const save = () =>
    run('save', { id: item.id, file, base: draft?.base ?? base, after: draft?.text ?? base }, () => {
      edit()
      show()
      onSave?.(draft.text)
      notify('File saved')
    })
  return (
    <div className="stack editorPane" data-dirty={!!draft}>
      <div className="editorBar">
        <div className="tabs">
          <button className={mode === 'read' ? 'active' : ''} onClick={() => mark('read')}>
            Live preview
          </button>
          <button className={mode === 'edit' ? 'active' : ''} onClick={() => mark('edit')}>
            Edit
          </button>
        </div>
        <span className="spacer" />
        <button onClick={() => (history ? show() : run('history', { id: item.id, file }, show))}>
          <History />
          Version history
        </button>
        {draft && <button onClick={() => edit()}>Discard</button>}
        <button className="primary" disabled={!draft} onClick={save}>
          Save changes
        </button>
      </div>
      {item.id === '@memory' && file === 'SOUL.md' && <SoulSetup dirty={!!draft} />}
      {hint && <small className="muted">{hint}</small>}
      <div className="editorBody">
        {mode === 'read' ? (
          <Markdown key={draft?.base ?? base} text={text} change={change} />
        ) : (
          <textarea
            className="editor"
            value={draft?.text ?? base}
            placeholder="Write in Markdown…"
            onChange={(e) => change(e.target.value)}
          />
        )}
      </div>
      {history && (
        <section className="panel historyPanel">
          {!history.length && <Empty>No saved versions</Empty>}
          {history.map((v) => (
            <details key={v.event}>
              <summary>
                {date(v.at)} · {actors[v.actor]} · #{v.event}
              </summary>
              <pre>{v.after}</pre>
              <button
                className="secondary"
                onClick={() => {
                  edit({ base, text: v.after })
                  notify('Loaded into editor. Save to restore.')
                }}
              >
                Load this version
              </button>
            </details>
          ))}
        </section>
      )}
    </div>
  )
}
function Find() {
  const [text, set] = useState('')
  const { projects, all, events, go, open } = useApp()
  const results = [
    ...Object.keys(nav).map((n) => [n, () => go(n)]),
    ...projects.map((p) => [p.name, () => go('Projects', p.id)]),
    ...all.map((t) => [t.text, () => go('To-do')]),
    ...events.map((e) => [
      '#' + e.id + ' ' + (topics[e.topic]?.label || e.topic),
      () => open({ type: 'trace', id: e.id })
    ])
  ]
    .filter(([n]) => n.toLowerCase().includes(text.toLowerCase()))
    .slice(0, 12)
  return (
    <Modal title="Search workspace">
      <input
        autoFocus
        value={text}
        onChange={(e) => set(e.target.value)}
        placeholder="Pages, projects, tasks or input IDs…"
        onKeyDown={(e) => {
          if (e.key === 'Enter') results[0]?.[1]()
        }}
      />
      {results.map(([label, fn], i) => (
        <button key={i} className="row" onClick={fn}>
          {label}
        </button>
      ))}
      {!results.length && <Empty>No matches</Empty>}
    </Modal>
  )
}
createRoot(document.getElementById('root')).render(<Root />)

function ProjectFiles({ item, initialFile }) {
  const { run, notify, go } = useApp()
  const { entries, id } = item
  const [file, select] = useState(
    initialFile || entries.find((e) => e.file === 'PROJECT.md')?.file || entries[0]?.file
  )
  const [adding, add] = useState('')
  const [hidden, hide] = useState(false)
  const [closed, collapse] = useState(() =>
    Object.fromEntries(entries.filter((e) => e.folder).map((e) => [e.file, true]))
  )
  const dragging = useRef()
  const [target, highlight] = useState(null)
  const [doc, loaded] = useState()
  const entry = entries.find((e) => e.file === file)
  const folder = entry?.folder ? file : file?.split('/').slice(0, -1).join('/') || ''
  const canChange = () =>
    !document.querySelector('.editorPane[data-dirty="true"]') || confirm('Discard unsaved edits?')
  useEffect(() => {
    let active = true
    if (entry?.editable)
      run('readDocument', { id, file }, (text) => {
        if (active) loaded({ file, text })
      })
    return () => {
      active = false
    }
  }, [id, file, entry?.revision, entry?.editable])
  const reveal = (path) => {
    collapse((old) => Object.fromEntries(Object.entries(old).filter(([dir]) => !path?.startsWith(dir + '/'))))
    loaded()
    select(path)
    add('')
  }
  const move = (source, destination) => {
    if (source.file === destination) return add('')
    if (!canChange()) return
    run('moveFile', { id, file: source.file, revision: source.revision, destination }, () =>
      reveal(destination)
    )
  }
  const drop = (dir) => ({
    onDragOver: (e) => {
      if (!dragging.current) return
      e.preventDefault()
      highlight(dir)
    },
    onDragLeave: () => highlight(null),
    onDrop: (e) => {
      e.preventDefault()
      highlight(null)
      const source = dragging.current
      if (source) move(source, (dir ? dir + '/' : '') + source.file.split('/').pop())
    }
  })
  const choose = (path) => {
    if (file === path || !canChange()) return
    add('')
    loaded()
    select(path)
  }
  const create = (e) => {
    e.preventDefault()
    let name = e.currentTarget.elements.filename.value.trim()
    if (!name || name.includes('/')) return notify('Enter a single file or folder name')
    if (adding === 'document' && !name.includes('.')) name += '.md'
    const path = folder ? folder + '/' + name : name
    if (adding === 'rename') return move(entry, path)
    if (!canChange()) return
    run(adding, { id, file: path }, () => reveal(path))
  }
  return (
    <div className="stack fillPage">
      <header>
        <button
          aria-label={hidden ? 'Show files' : 'Hide files'}
          aria-expanded={!hidden}
          title={hidden ? 'Show files' : 'Hide files'}
          onClick={() => hide(!hidden)}
        >
          <PanelLeft />
        </button>
        <button className="secondary" onClick={() => add('document')}>
          <Plus />
          New file
        </button>
        <button className="secondary" onClick={() => add('folder')}>
          <FolderClosed />
          New folder
        </button>
        {entry?.movable && (
          <button title={'Rename ' + file} aria-label="Rename file" onClick={() => add('rename')}>
            <Pencil />
          </button>
        )}
        {(entry?.movable || entry?.deletable) && (
          <button
            title={'Delete ' + file}
            aria-label={entry.folder ? 'Delete folder' : 'Delete file'}
            onClick={() => {
              if (
                canChange() &&
                confirm(
                  'Move ' +
                    file +
                    (entry.folder ? ' and all its contents, including hidden files,' : '') +
                    ' to workspace trash? Journal history is kept.'
                )
              )
                run(
                  entry.folder ? 'deleteFolder' : 'deleteFile',
                  { id, file, revision: entry.revision },
                  () => {
                    reveal(file.split('/').slice(0, -1).join('/') || null)
                    notify('Moved to workspace trash')
                  }
                )
            }}
          >
            <Trash2 />
          </button>
        )}
        <span className="spacer" />
        {!item.id.startsWith('@') && (
          <button
            aria-label={'Delete ' + item.name}
            onClick={() => {
              if (confirm('Delete ' + item.name + '? Files are removed; journal history is kept.'))
                run('deleteProject', { id }, () => go('Projects'))
            }}
          >
            <Cog />
          </button>
        )}
        <button onClick={() => run('projectFolder', { id })}>
          Open in Finder <ArrowUpRight />
        </button>
      </header>
      {adding && (adding !== 'rename' || entry?.movable) && (
        <form key={adding + folder} className="inline" onSubmit={create}>
          <code>{folder || item.name}/</code>
          <input
            autoFocus
            required
            defaultValue={adding === 'rename' ? file.split('/').pop() : ''}
            name="filename"
            aria-label="Name"
            placeholder={adding === 'folder' ? 'Folder name' : 'File name · defaults to .md'}
          />
          <button type="button" onClick={() => add('')}>
            Cancel
          </button>
          <button className="primary">{adding === 'rename' ? 'Rename' : 'Create'}</button>
        </form>
      )}
      <div className={'fileGrid' + (hidden ? ' treeHidden' : '')}>
        {!hidden && (
          <div className="fileTree">
            <button
              {...drop('')}
              data-drop={target === ''}
              className={!entry ? 'chosen' : ''}
              onClick={() => choose(null)}
            >
              <FolderClosed />
              <span>{item.name}</span>
            </button>
            {entries.map((e) => {
              const parts = e.file.split('/')
              const name = parts.pop()
              if (parts.some((_, i) => closed[parts.slice(0, i + 1).join('/')] === true)) return null
              const Arrow = closed[e.file] === true ? ChevronRight : ChevronDown
              return (
                <div
                  className="treeRow"
                  key={e.file}
                  style={{ paddingLeft: 8 + parts.length * 12 }}
                  {...(e.folder ? drop(e.file) : {})}
                  data-drop={target === e.file}
                >
                  {e.folder && (
                    <button
                      className="fold"
                      aria-label={(closed[e.file] === true ? 'Expand ' : 'Collapse ') + name}
                      aria-expanded={closed[e.file] !== true}
                      onClick={() => collapse({ ...closed, [e.file]: closed[e.file] !== true })}
                    >
                      <Arrow />
                    </button>
                  )}
                  <button
                    title={e.file}
                    className={file === e.file ? 'chosen' : ''}
                    draggable={!!e.movable}
                    onDragStart={(event) => {
                      dragging.current = e
                      event.dataTransfer.effectAllowed = 'move'
                      event.dataTransfer.setData('text/plain', e.file)
                    }}
                    onDragEnd={() => {
                      dragging.current = null
                      highlight(null)
                    }}
                    onClick={() => choose(e.file)}
                  >
                    {e.folder ? <FolderClosed /> : <FileText />}
                    <span>{name}</span>
                  </button>
                </div>
              )
            })}
          </div>
        )}
        <div className="stack fileMain">
          {entry?.editable && doc?.file === file ? (
            <Editor
              key={file}
              item={{ id, docs: { [file]: doc.text } }}
              onSave={(text) => loaded({ file, text })}
            />
          ) : (
            <div className="panel job">
              <p>
                {!entry || entry.folder
                  ? 'Create a document or folder here. To add PDFs, images and other files, copy them into the workspace in Finder and refresh.'
                  : 'Use Finder for supporting files or text over 500 KB.'}
              </p>
              <button onClick={() => run('projectFolder', { id, file })}>
                Show in Finder <ArrowUpRight />
              </button>
            </div>
          )}
        </div>
      </div>
    </div>
  )
}
