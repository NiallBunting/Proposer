import Chat from './chat.jsx'
import Scheduled from './scheduled.jsx'
import Settings from './settings.jsx'
import React, { useEffect, useState, useContext, createContext } from 'react'
import { createRoot } from 'react-dom/client'
import {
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
  Database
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
const labels = {
  'calendar.changed': 'Calendar change',
  'file.changed': 'File change',
  'output.requested': 'Tool output',
  'email.received': 'Email received',
  'review.due': 'Project review',
  'owner.edit': 'Workspace edit',
  'task.due': 'Scheduled task',
  'dream.run': 'Dreamer',
  'chat.received': 'Chat message'
}
const actors = {
  scheduler: 'Scheduler',
  external: 'Tool output',
  proposer: 'Proposer',
  pa: 'Personal assistant',
  dream: 'Dream worker',
  owner: 'You'
}
const icons = {
  'email.received': Mail,
  'review.due': Moon,
  'owner.edit': Pencil,
  'chat.received': MessagesSquare
}
const actionTitle = (op) =>
  op.call.title || op.call.name || (op.call.job ? 'Memory · ' + op.call.job : 'Update project summary')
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
    return match ? [{ p, n, done: match[1] !== ' ', text: match[2].split(' <!--')[0] }] : []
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
    !document.querySelector('.editor[data-dirty="true"]') || confirm('Discard unsaved edits?')
  const go = (name, id = null) => {
    if (!safeToLeave()) return
    open(null)
    setPage(name)
    select(id)
    document.querySelector('main')?.scrollTo(0, 0)
  }
  const run = async (command, payload, success) => {
    try {
      const response = await window.owner.request(command, payload)
      if (response.state && typeof response.state === 'object') set(response.state)
      success?.(response.result ?? response)
    } catch (e) {
      notify(e.message.split('Error: ').pop())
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
    Memory: <Editor item={{ name: 'Personal memory', id: '@memory', docs: data.memory }} />,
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
              {[0, 7].includes(i) && <small>{i ? 'Configuration' : 'Workspace'}</small>}
              <button className={page === key ? 'active' : ''} onClick={() => go(key)}>
                <Icon />
                {key}
                {key === 'Approvals' && data.pending.length > 0 && <b>{data.pending.length}</b>}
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
              <article key={page + project}>
                <div className="heading">
                  <div>
                    <h1>{current?.name || (page === 'Memory' ? 'Personal memory' : page)}</h1>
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
                </div>
                {pages[page]}
              </article>
            )}
          </main>
        </div>
      </div>
      {modal?.type === 'new' && <Create initial={modal.kind} />}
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
function Approvals() {
  const { pending, open, name, page } = useApp()
  return (
    <Section title="Approvals" count={pending.length}>
      {!pending.length && <Empty>All caught up. No decisions pending.</Empty>}
      {pending
        .slice()
        .reverse()
        .slice(0, page === 'Overview' ? 2 : undefined)
        .map((op) => (
          <div className="row approval" key={op.token}>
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
            <button className="review" onClick={() => open({ type: 'review', op })}>
              Review
            </button>
          </div>
        ))}
    </Section>
  )
}
function Todos() {
  const { items, all, page, run, projects } = useApp()
  const [done, show] = useState(false),
    home = page === 'Overview'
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
      {list.map(({ p, n, text, done }) => (
        <button
          className="task row"
          key={p.id + n}
          onClick={() => {
            const base = p.docs['TASKS.md'],
              lines = base.split('\n')
            lines[n] = lines[n].replace(/^- \[.\]/, done ? '- [ ]' : '- [x]')
            run('save', { id: p.id, file: 'TASKS.md', base, after: lines.join('\n') })
          }}
        >
          <span className={'checkbox ' + (done ? 'checked' : '')}>{done && <Check size={13} />}</span>
          <span className="grow">{text}</span>
          <Tag tone={['purple', 'green', 'amber'][projects.indexOf(p) % 3]}>{p.name}</Tag>
        </button>
      ))}
    </Section>
  )
}
function Projects() {
  const { projects, go, page } = useApp()
  return (
    <Section title="Projects" flat>
      <div className="gallery">
        {projects.slice(0, page === 'Overview' ? 3 : undefined).map((p, i) => {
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
  const { events, page, open } = useApp()
  const [filter, set] = useState('')
  const home = page === 'Overview'
  const list = events.filter((e) => !filter || e.topic === filter).slice(0, home ? 4 : undefined)
  return (
    <Section title="Inputs">
      {!home && (
        <header>
          <h2>Event history</h2>
          <select value={filter} onChange={(e) => set(e.target.value)}>
            <option value="">All sources</option>
            {Object.entries(labels).map(([id, n]) => (
              <option key={id} value={id}>
                {n}
              </option>
            ))}
          </select>
        </header>
      )}
      {!list.length && <Empty>No matching inputs yet.</Empty>}
      {list.map((e) => {
        const hint = e.steps.find((s) => s.question?.type === 'hint')?.answer
        const action =
          e.action ||
          (e.steps.some((s) => s.reply) ? 'answered' : '') ||
          e.steps.find((s) => s.outcome)?.outcome ||
          e.state
        return (
          <button className="row input" key={e.id} onClick={() => open({ type: 'trace', id: e.id })}>
            <Glyph icon={icons[e.topic] || Activity} tone={hint ? 'blue' : 'purple'} />
            <strong>{labels[e.topic] || e.topic}</strong>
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
                action === 'pending' ? 'amber' : action === 'executed' || action === 'done' ? 'green' : ''
              }
            >
              {action === 'pending' ? 'Pending review' : action}
            </Tag>
            <time>{date(e.created)}</time>
            <ChevronRight />
          </button>
        )
      })}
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
          uncertain: 'Delivery uncertain. Check the destination before trying again.',
          failed: 'Output failed. Check Inputs.',
          rejected: 'Rejected',
          blocked: 'Blocked by current settings',
          conflict: 'File changed. Request closed without writing.'
        }[state] || state
      )
    })
  return (
    <Modal title="Review change" wide>
      <h3>{actionTitle(op)}</h3>
      <p>
        {actors[op.actor]} · {op.destination || name(op.call.project)} {op.file && ' / ' + op.file}
      </p>
      <code>{op.call.tool}</code>
      {op.stale && <p>The file changed. Refresh to review a new version before approving.</p>}
      <h4>{op.external ? 'Exact output' : 'File after approval'}</h4>
      <pre>{op.external ? JSON.stringify(op.call, null, 2) : op.after}</pre>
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
function TraceTags({ step: s }) {
  const tainted = s.tainted || s.question || s.reader || s.model
  const proposer = (s.actor === 'proposer' && !s.reader) || s.outcome?.startsWith('Route to ')
  return (
    <>
      {tainted && <span className="traceTag taint">Tainted</span>}
      {proposer && <span className="traceTag proposal">Proposer</span>}
      {(s.gate || s.policy || s.question) && <span className="traceTag gate">Policy gate</span>}
    </>
  )
}
function Trace({ id }) {
  const { run, pending, open, events } = useApp()
  const updated = events.find((e) => e.id === id)?.steps.length
  const [trace, set] = useState(),
    [raw, reveal] = useState()
  useEffect(() => {
    run('trace', { id }, set)
  }, [id, updated])
  useEffect(() => {
    // Show the original input at the top. It is fetched per view for the owner and never enters events or logs.
    if (trace?.event?.topic === 'email.received' && raw === undefined) run('raw', { id }, reveal)
  }, [trace, id])
  const op = pending.find((p) => p.event === id)
  const mail = trace?.event?.topic === 'email.received' && raw ? mailParts(raw) : null
  return (
    <Modal title={'Input #' + id} wide>
      {trace && (
        <>
          <h3>
            {labels[trace.event.topic]} · {date(trace.event.created)}
          </h3>
          {mail && (
            <>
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
              <pre>{mail.text}</pre>
              <button onClick={() => reveal(null)}>Hide original</button>
            </>
          )}
          <pre>{JSON.stringify(JSON.parse(trace.event.metadata), null, 2)}</pre>
          {['file.changed', 'calendar.changed'].includes(trace.event.topic) &&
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
          <h4>Processing history</h4>
          <p className="traceNote">
            Tainted answers can be wrong even when they pass validation. Expand a step to inspect the
            permitted choices and checks.
          </p>
          {trace.steps.map((s, i) => (
            <details key={i}>
              <summary>
                <TraceTags step={s} />
                {s.question
                  ? (s.question.prompt ||
                      { kind: 'Booking type', topic: 'Initial hint', select: 'Candidate selection' }[
                        s.question.id
                      ]) +
                    ' → ' +
                    (s.valid ? String(s.answer) + ' · validated' : 'Rejected')
                  : s.selected
                    ? s.selected.tool + ' · ' + s.policy
                    : s.reader
                      ? 'Reader · ' + s.reader
                      : (s.tainted && s.reply
                          ? s.error
                            ? 'PA request rejected or failed'
                            : s.outcome || 'PA model reply'
                          : s.reply) ||
                        s.outcome ||
                        s.state ||
                        s.error}
              </summary>
              <pre>{JSON.stringify(s, null, 2)}</pre>
            </details>
          ))}
          {trace.children.map((c) => (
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
              <button className="primary" onClick={() => open({ type: 'review', op })}>
                Review change
              </button>
            </footer>
          )}
        </>
      )}
    </Modal>
  )
}
function Editor({ item, onSave }) {
  const { run, notify } = useApp()
  const [file, choose] = useState(Object.keys(item.docs)[0]),
    [draft, edit] = useState(),
    [history, show] = useState()
  const base = item.docs[file]
  const save = () =>
    run('save', { id: item.id, file, base: draft?.base ?? base, after: draft?.text ?? base }, () => {
      edit()
      show()
      onSave?.(draft.text)
      notify('File saved')
    })
  return (
    <div className="stack">
      {item.id === '@memory' && (
        <div className="tabs">
          {Object.keys(item.docs).map((f) => (
            <button
              key={f}
              className={f === file ? 'active' : ''}
              onClick={() => {
                if (!draft || confirm('Discard unsaved edits?')) {
                  choose(f)
                  edit()
                  show()
                }
              }}
            >
              {f}
            </button>
          ))}
        </div>
      )}
      <textarea
        className="editor"
        data-dirty={!!draft}
        value={draft?.text ?? base}
        placeholder="Write in Markdown…"
        onChange={(e) => edit({ base: draft?.base ?? base, text: e.target.value })}
      />
      <footer>
        <button onClick={() => (history ? show() : run('history', { id: item.id, file }, show))}>
          <History />
          Version history
        </button>
        <span className="spacer" />
        {draft && <button onClick={() => edit()}>Discard</button>}
        <button className="primary" disabled={!draft} onClick={save}>
          Save changes
        </button>
      </footer>
      {history && (
        <section className="panel">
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
    ...events.map((e) => ['#' + e.id + ' ' + labels[e.topic], () => open({ type: 'trace', id: e.id })])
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
  const { run, notify } = useApp()
  const { entries, id } = item
  const [file, select] = useState(entries.find((e) => e.file === 'PROJECT.md')?.file || entries[0]?.file)
  const [adding, add] = useState('')
  const [doc, loaded] = useState()
  const entry = entries.find((e) => e.file === file)
  const folder = entry?.folder ? file : file?.split('/').slice(0, -1).join('/') || ''
  const canChange = () =>
    !document.querySelector('.editor[data-dirty="true"]') || confirm('Discard unsaved edits?')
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
    <div className="stack">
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
        <div className="stack">
          <h2>{file || item.name}</h2>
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
