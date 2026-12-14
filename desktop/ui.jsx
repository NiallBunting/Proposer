import { isReviewFailure } from './timeline.js'
import Timeline, { ProposerChat, ReviewFailure } from './timeline.jsx'
import Chat, { Decision } from './chat.jsx'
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
  Database,
  Cog
} from 'lucide-react'
import Landscape from './landscape.jsx'

const ctx = createContext()
const useApp = () => useContext(ctx)
const nav = {
  Overview: LayoutDashboard,
  Approvals: Inbox,
  'To-do': CircleCheck,
  Projects: FolderClosed,
  Memory: Brain,
  Chat: MessagesSquare,
  Inputs: Activity,
  Scheduled: Clock3,
  Settings: Settings2
}
const topics = {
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
const actionTitle = (op) =>
  (op.inspection && 'Run ' + op.call.tool + ' for this input') ||
  op.call.title ||
  op.call.name ||
  (op.call.tool.startsWith('workspace.') && op.call.path) ||
  (op.call.tool === 'memory.note' && 'Save unverified memory note') ||
  (op.call.job ? 'Memory · ' + op.call.job : 'Update project summary')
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
function mailParts(raw) {
  let body = raw.body || ''
  let subject = raw.subject
  if (subject === undefined) {
    const cut = body.indexOf('\n')
    if (raw.key === undefined || cut < 0) return { ...raw, subject: '', text: body }
    subject = body.slice(0, cut)
    body = body.slice(cut + 1)
  } else if (body.startsWith(subject + '\n')) {
    body = body.slice(subject.length + 1)
  }
  return { ...raw, subject, text: body }
}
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
  const [sidebar, mount] = useState(null)
  const [data, set] = useState(),
    [page, setPage] = useState('Overview'),
    [modal, open] = useState(),
    [toast, notify] = useState(''),
    [collapsed, fold] = useState(false),
    [project, select] = useState(null)
  const safeToLeave = () =>
    !document.querySelector('.editorPane[data-dirty="true"]') || confirm('Discard unsaved edits?')
  const go = (name, id = null) => {
    if (!safeToLeave()) return
    open(null)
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
    { '@memory': 'Personal memory', '@config': 'Settings' }[id] ||
    id
  const all = projects.flatMap(tasks)
  const items = all.filter((t) => !t.done)
  const state = { ...data, projects, items, all, name, run, go, open, notify, page, project }
  const add = (type) => open({ type: 'new', kind: type })
  const current = page === 'Projects' ? projects.find((p) => p.id === project) : null
  const pages = {
    Overview: <Overview />,
    Approvals: <Approvals />,
    'To-do': <Todos />,
    Projects: current ? <ProjectFiles key={current.id} item={current} /> : <Projects />,
    Memory: <ProjectFiles item={{ name: 'Personal memory', id: '@memory', entries: data.memory }} />,
    Dreamer: <ProjectFiles item={{ name: 'Dreamer workspace', id: '@dreamer', entries: data.dreamer }} />,
    Chat: <Chat key={data.storage} app={state} sidebar={sidebar} />,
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
              <button className={page === key ? 'active' : ''} onClick={() => go(key)}>
                <Icon />
                {key}
                {key === 'Approvals' && approvalCount(data) > 0 && <b>{approvalCount(data)}</b>}
              </button>
              {key === 'Chat' && page === 'Chat' && <div ref={mount} className="chatNav" />}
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
              <article key={page + project} className={page === 'Approvals' ? 'wide' : undefined}>
                <div className="heading">
                  <div>
                    <h1>
                      {current?.name ||
                        { Memory: 'Personal memory', Dreamer: 'Dreamer workspace' }[page] ||
                        page}
                    </h1>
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
                  {page === 'Approvals' && approvalCount(data) > 0 && <DeclineAll />}
                </div>
                {pages[page]}
              </article>
            )}
          </main>
        </div>
      </div>
      {modal?.type === 'new' && <Create initial={modal.kind} />}
      {modal?.type === 'review' && <Review op={modal.op} />}
      {modal?.type === 'trace' && <Trace initialChat={modal.chat} key={modal.id} id={modal.id} />}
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
  const Icon = nav[title],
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
          <button className="quiet" onClick={() => go(title)}>
            View all <ArrowRight size={14} />
          </button>
        </header>
      )}
      {children}
    </section>
  )
}
function Overview() {
  return (
    <div className="stack">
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
const approvalCount = ({ pending, contactRequests, events }) =>
  pending.length + contactRequests.length + events.filter((e) => e.state === 'disclosure').length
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
function ContactApproval({ request: { event, address, domain } }) {
  const { run, go, page } = useApp()
  const [action, choose] = useState('')
  if (page === 'Overview')
    return (
      <button className="row" onClick={() => go('Approvals')}>
        <strong>Share sender with Proposer?</strong>
        <span className="grow">Input #{event}</span>View sender
      </button>
    )
  return (
    <div className="row contactReview">
      <div className="grow">
        <strong>Share {address} with Proposer?</strong>
        <sub>
          Proposer sees this sender as username and domain codes until shared. Applies across mailboxes;
          domain access also recognises other senders at {domain}. Senders can be forged.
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
          <option value="both">This username and whitelist domain</option>
          <option value="all">All usernames from this domain</option>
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
function Approvals() {
  const { pending, contactRequests, events, open, name, page, run } = useApp()
  const count = approvalCount({ pending, contactRequests, events })
  const held = events.filter((e) => e.state === 'disclosure')
  const [details, setDetails] = useState([])
  const ids = contactRequests.map((r) => r.event).join(',')
  useEffect(() => {
    if (page !== 'Approvals' || !ids) return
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
          <button className="row approval" key={op.token} onClick={() => open({ type: 'review', op })}>
            <Glyph
              icon={op.actor === 'dream' ? Moon : op.actor === 'pa' ? MessagesSquare : Plane}
              tone={op.actor === 'dream' ? 'purple' : 'blue'}
            />
            <div className="grow">
              <strong>{actionTitle(op)}</strong>
              <sub>
                {op.destination || name(op.call.project)} · {actors[op.actor]}
              </sub>
            </div>
            <span className="review">Review</span>
          </button>
        ))}
      {held.map((e) => (
        <button
          className="row approval"
          key={'held-' + e.id}
          onClick={() => open({ type: 'trace', id: e.id })}
        >
          <Glyph icon={topics[e.topic]?.icon || Activity} tone="amber" />
          <div className="grow">
            <strong>Share held text with Proposer?</strong>
            <sub>
              Input #{e.id} · {e.metadata.name || topics[e.topic]?.label || e.topic} · held answers stay
              hidden
            </sub>
          </div>
          <span className="review">Review disclosure</span>
        </button>
      ))}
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
        const action =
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
            <strong>{topics[e.topic]?.label || e.topic}</strong>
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
function Review({ op }) {
  const { run, name, open, notify } = useApp()
  const decide = (approve) =>
    run('review', { token: op.token, approve }, (state) => {
      open(null)
      notify(
        {
          executed: 'Completed',
          queued: 'Approved for this call',
          uncertain: 'Delivery uncertain. Check the destination before trying again.',
          failed: 'Output failed. Check Inputs.',
          rejected: 'Rejected',
          blocked: 'Blocked by current settings',
          conflict: 'File changed. Request closed without writing.'
        }[state] || state
      )
    })
  return (
    <Modal title={op.inspection ? 'Review tool request' : 'Review change'} wide>
      <h3>{actionTitle(op)}</h3>
      <p>
        {actors[op.actor]} · {op.destination || name(op.call.project)} {op.file && ' / ' + op.file}
      </p>
      <code>{op.call.tool}</code>
      {op.stale && <p>The file changed. Refresh to review a new version before approving.</p>}
      <h4>
        {op.inspection
          ? 'Tool request · result shared with the model'
          : op.external
            ? 'Exact output'
            : 'File after approval'}
      </h4>
      <pre>{op.external || op.inspection ? JSON.stringify(op.call, null, 2) : op.after}</pre>
      <details>
        <summary>Exact parameters and approval ID</summary>
        <pre>{JSON.stringify(op, null, 2)}</pre>
      </details>
      <footer>
        <button onClick={() => open({ type: 'trace', id: op.event })}>
          Input #{op.event}
          <ArrowUpRight />
        </button>
        <span className="spacer" />
        <button className="secondary" onClick={() => decide(false)}>
          Reject
        </button>
        {op.stale && op.call.job ? (
          <p>Reject this outdated plan and run the job again.</p>
        ) : op.stale ? (
          <button
            className="primary"
            onClick={() =>
              run('refreshProposal', { token: op.token }, (next) => open({ type: 'review', op: next }))
            }
          >
            Refresh changed file
          </button>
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
function Trace({ id, initialChat = false }) {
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
  const [chat, showChat] = useState(initialChat)
  const worker = event?.topic === 'task.due' ? 'Schedule' : event?.topic === 'dream.run' ? 'Dreamer' : null
  const decide = (token, approve, reuse) => run('disclose', { id, token, approve, reuse })
  const [trace, set] = useState(),
    [raw, reveal] = useState()
  useEffect(() => {
    run('trace', { id, chat }, set)
  }, [id, updated, event?.state, chat])
  useEffect(() => {
    // Show the original input at the top. It is fetched per view for the owner and never enters events or logs.
    if (trace?.signals && ['email.received', 'file.changed'].includes(trace.event.topic) && raw === undefined)
      run('raw', { id }, reveal)
  }, [trace, id])
  const wait = event?.state === 'waiting' && app.status.find((s) => s.id === event.metadata.connection)
  const op = pending.find((p) => p.event === id)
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
              ['email.received', 'file.changed', 'calendar.changed'].includes(trace.event.topic))) && (
            <button className="secondary jumpApproval" onClick={() => showChat(true)}>
              <MessagesSquare />
              View {worker || 'Proposer'} chat
            </button>
          )}
          {chat && (
            <ProposerChat
              name={worker || 'Proposer'}
              fileKey={file?.key}
              trace={trace}
              close={() => showChat(false)}
              app={app}
              decision={(eventId) => {
                const request = pending.find((p) => p.event === eventId)
                return request && <Decision key={request.token} op={request} app={app} />
              }}
            />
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
                  <pre>{file.diff}</pre>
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
          {trace.event.topic === 'calendar.changed' &&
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
          <Timeline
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
            <button key={turn.event.id} className="row" onClick={() => showChat(true)}>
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
          <span key={prefix + key++} className="mdLink">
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
// Rendered reading view. Everything is React text nodes; tainted files can never inject markup.
function Markdown({ text }) {
  const lines = String(text ?? '').split('\n')
  const blocks = []
  let para = []
  const flush = () => {
    if (para.length) blocks.push(<p key={blocks.length}>{inlineMd(para.join(' '), 'p' + blocks.length)}</p>)
    para = []
  }
  for (let i = 0; i < lines.length; i++) {
    const line = lines[i]
    const head = /^(#{1,6})\s+(.*)$/.exec(line)
    const quote = /^\s*>\s?(.*)$/.exec(line)
    const item = /^\s*([-*]|\d+[.)])\s+(\[[ xX]\]\s+)?(.*)$/.exec(line)
    if (/^\s*```/.test(line)) {
      flush()
      const body = []
      i++
      while (i < lines.length && !/^\s*```/.test(lines[i])) body.push(lines[i++])
      blocks.push(
        <pre key={blocks.length}>
          <code>{body.join('\n')}</code>
        </pre>
      )
    } else if (head) {
      flush()
      const Tag = 'h' + head[1].length
      blocks.push(<Tag key={blocks.length}>{inlineMd(head[2], 'h' + blocks.length)}</Tag>)
    } else if (/^\s*(?:-{3,}|\*{3,})\s*$/.test(line)) {
      flush()
      blocks.push(<hr key={blocks.length} />)
    } else if (quote) {
      flush()
      const body = [quote[1]]
      while (i + 1 < lines.length && /^\s*>\s?/.test(lines[i + 1]))
        body.push(lines[++i].replace(/^\s*>\s?/, ''))
      blocks.push(
        <blockquote key={blocks.length}>{inlineMd(body.join(' '), 'q' + blocks.length)}</blockquote>
      )
    } else if (item) {
      flush()
      const ordered = /^\d/.test(item[1])
      const items = []
      for (;;) {
        const m = /^\s*([-*]|\d+[.)])\s+(\[[ xX]\]\s+)?(.*)$/.exec(lines[i])
        if (!m) break
        items.push({ mark: m[2], body: m[3] })
        i++
      }
      const List = ordered ? 'ol' : 'ul'
      blocks.push(
        <List key={blocks.length}>
          {items.map(({ mark, body }, n) => (
            <li key={n}>
              {mark && <span className="taskMark">{/[Xx]/.test(mark) ? '☑' : '☐'}</span>}
              {inlineMd(body, 'li' + blocks.length + '-' + n)}
            </li>
          ))}
        </List>
      )
    } else if (!line.trim()) flush()
    else para.push(line.trim())
  }
  flush()
  return <div className="md">{blocks}</div>
}
function Editor({ item, onSave }) {
  const { run, notify } = useApp()
  const [file] = useState(Object.keys(item.docs)[0]),
    [draft, edit] = useState(),
    [history, show] = useState(),
    [mode, mark] = useState('read')
  const base = item.docs[file]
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
            Read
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
      <div className="editorBody">
        {mode === 'read' && !draft ? (
          <Markdown text={base} />
        ) : (
          <textarea
            className="editor"
            value={draft?.text ?? base}
            placeholder="Write in Markdown…"
            onChange={(e) => edit({ base: draft?.base ?? base, text: e.target.value })}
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

function ProjectFiles({ item }) {
  const { run, notify, go } = useApp()
  const { entries, id } = item
  const [file, select] = useState(entries.find((e) => e.file === 'PROJECT.md')?.file || entries[0]?.file)
  const [adding, add] = useState('')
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
  }, [id, file, entry?.modified, entry?.editable])
  const create = (e) => {
    e.preventDefault()
    let name = e.currentTarget.elements.filename.value.trim()
    if (!name || name.includes('/')) return notify('Enter a single file or folder name')
    if (adding === 'document' && !name.includes('.')) name += '.md'
    const path = folder ? folder + '/' + name : name
    if (!canChange()) return
    run(adding, { id, file: path }, () => {
      select(path)
      add('')
    })
  }
  return (
    <div className="stack fillPage">
      <header>
        <button className="secondary" onClick={() => add('document')}>
          <Plus />
          New file
        </button>
        <button className="secondary" onClick={() => add('folder')}>
          <FolderClosed />
          New folder
        </button>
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
      {adding && (
        <form key={adding + folder} className="inline" onSubmit={create}>
          <code>{folder || item.name}/</code>
          <input
            autoFocus
            required
            name="filename"
            aria-label="Name"
            placeholder={adding === 'folder' ? 'Folder name' : 'File name · defaults to .md'}
          />
          <button type="button" onClick={() => add('')}>
            Cancel
          </button>
          <button className="primary">Create</button>
        </form>
      )}
      <div className="fileGrid">
        <div className="fileTree">
          <button
            className={!entry ? 'chosen' : ''}
            onClick={() => {
              if (canChange()) select(null)
            }}
          >
            <FolderClosed />
            {item.name}
          </button>
          {entries.map((e) => (
            <button
              key={e.file}
              title={e.file}
              className={file === e.file ? 'chosen' : ''}
              style={{ paddingLeft: 12 + e.file.split('/').length * 12 }}
              onClick={() => {
                if (file !== e.file && canChange()) {
                  loaded()
                  select(e.file)
                }
              }}
            >
              {e.folder ? <FolderClosed /> : <FileText />}
              <span>{e.file.split('/').pop()}</span>
            </button>
          ))}
        </div>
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
