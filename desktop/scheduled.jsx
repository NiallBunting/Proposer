import React, { useState, useRef, useEffect } from 'react'
import { Clock3, Moon, Play, ArrowUpRight, MessagesSquare, X, ChevronDown } from 'lucide-react'

const zone = Intl.DateTimeFormat().resolvedOptions().timeZone
const zones = Intl.supportedValuesOf('timeZone')
function ChatButton({ event, go }) {
  if (!event) return null
  return (
    <button className="secondary" onClick={() => go('Chat', event.id)}>
      <MessagesSquare />
      View Schedule chat
    </button>
  )
}
function Job({ job, app, close }) {
  const [base] = useState(app.jobBase)
  const [draft, set] = useState(job)
  const { run, notify } = app
  const dialog = useRef(null)
  useEffect(() => {
    const node = dialog.current
    node.showModal()
    return () => node.close()
  }, [])
  const { repeat = job.days?.length === 7 ? 'daily' : 'weekly', days = [], date, timeZone = zone } = draft
  const file = repeat === 'file'
  const recurring = repeat !== 'once'
  const update = (values) => set({ ...draft, ...values })
  const toggle = (key, label, value = draft[key] ?? false, change = () => update({ [key]: !value })) => (
    <div className="scheduleRow">
      {label}
      <button
        className={'switch ' + (value ? 'on' : '')}
        role="switch"
        aria-label={label}
        aria-checked={value}
        onClick={change}
      >
        <span />
      </button>
    </div>
  )
  const save = () => {
    const data = { ...draft, repeat, timeZone, base }
    if (file) {
      for (const key of ['time', 'date', 'endDate', 'timeZone']) delete data[key]
    } else {
      for (const key of ['inputId', 'fileHash', 'watchRevision']) delete data[key]
    }
    if (repeat !== 'weekly') delete data.days
    if (!recurring || !data.endDate) delete data.endDate
    run('job', data, () => {
      close?.()
      notify('Schedule saved')
    })
  }
  return (
    <dialog
      className="job scheduleDialog"
      aria-label="Schedule a task"
      ref={dialog}
      onCancel={close}
      onKeyDown={(e) => e.stopPropagation()}
    >
      <header>
        <h2>{job.id ? 'Edit schedule' : 'Schedule a task'}</h2>
        <button aria-label="Close schedule" onClick={close}>
          <X />
        </button>
      </header>
      <div className="scheduleForm">
        <textarea
          aria-label="Scheduled task title"
          placeholder="Instructions…"
          maxLength={4000}
          rows={4}
          value={draft.title}
          onChange={(e) => update({ title: e.target.value })}
        />
        <div className="scheduleGroup">
          <label className="scheduleRow">
            Run on
            <select
              aria-label="Schedule trigger"
              value={file ? 'file' : 'clock'}
              onChange={(e) =>
                update(
                  e.target.value === 'file'
                    ? { repeat: 'file' }
                    : { repeat: 'daily', time: draft.time || '09:00' }
                )
              }
            >
              <option value="clock">Date and time</option>
              <option value="file">File change</option>
            </select>
          </label>
          {file ? (
            <label className="scheduleRow">
              File input #
              <input
                type="number"
                min="1"
                aria-label="File input number"
                value={draft.inputId || ''}
                onChange={(e) => update({ inputId: Number(e.target.value) })}
              />
            </label>
          ) : (
            <>
              {toggle('repeat', 'Repeat task', recurring, () =>
                update({ repeat: recurring ? 'once' : 'daily' })
              )}
              {recurring && (
                <label className="scheduleRow">
                  Repeat
                  <select
                    aria-label="Repeat"
                    value={repeat}
                    onChange={(e) => update({ repeat: e.target.value })}
                  >
                    {['Daily', 'Weekly', 'Monthly', 'Yearly'].map((x) => (
                      <option key={x} value={x.toLowerCase()}>
                        {x}
                      </option>
                    ))}
                  </select>
                </label>
              )}
              {repeat === 'weekly' && (
                <div className="scheduleRow">
                  On
                  <div className="days">
                    {['Su', 'Mo', 'Tu', 'We', 'Th', 'Fr', 'Sa'].map((d, i) => (
                      <button
                        key={d}
                        aria-pressed={days.includes(i)}
                        className={days.includes(i) ? 'chosen' : ''}
                        onClick={() =>
                          update({ days: days.includes(i) ? days.filter((n) => n !== i) : [...days, i] })
                        }
                      >
                        {d}
                      </button>
                    ))}
                  </div>
                </div>
              )}
              <label className="scheduleRow">
                {recurring ? 'Start date' : 'Date'}
                <input
                  type="date"
                  value={date || ''}
                  onChange={(e) => update({ date: e.target.value || undefined })}
                />
              </label>
              <label className="scheduleRow">
                Time
                <span>
                  <input
                    aria-label="Task time"
                    type="time"
                    value={draft.time}
                    onChange={(e) => update({ time: e.target.value })}
                  />{' '}
                  {timeZone === 'Europe/London' ? 'United Kingdom Time' : timeZone.replaceAll('_', ' ')}
                </span>
              </label>
              {recurring && (
                <label className="scheduleRow">
                  End repeat
                  <select
                    aria-label="End repeat"
                    value={draft.endDate === undefined ? 'never' : 'date'}
                    onChange={(e) => update({ endDate: e.target.value === 'never' ? undefined : date || '' })}
                  >
                    <option value="never">Never</option>
                    <option value="date">On date</option>
                  </select>
                </label>
              )}
              {recurring && draft.endDate !== undefined && (
                <label className="scheduleRow">
                  End date
                  <input
                    aria-label="End date"
                    type="date"
                    min={date}
                    value={draft.endDate}
                    onChange={(e) => update({ endDate: e.target.value })}
                  />
                </label>
              )}
            </>
          )}
        </div>
        <details>
          <summary>
            Advanced <ChevronDown />
          </summary>
          {!file && (
            <div className="scheduleGroup">
              <label className="scheduleRow">
                Time zone
                <select
                  aria-label="Time zone"
                  value={timeZone}
                  onChange={(e) => update({ timeZone: e.target.value })}
                >
                  {[...new Set(['UTC', zone, timeZone, ...zones])].map((z) => (
                    <option key={z} value={z}>
                      {z === 'Europe/London' ? 'United Kingdom Time' : z.replaceAll('_', ' ')}
                    </option>
                  ))}
                </select>
              </label>
            </div>
          )}
          <div className="scheduleGroup">{toggle('newChat', 'Start each run in new chat')}</div>
        </details>
        <div className="scheduleGroup">
          <label className="scheduleRow">
            Project
            <select
              aria-label="Scheduled project"
              value={draft.target}
              onChange={(e) => update({ target: e.target.value })}
            >
              {app.projects.map((p) => (
                <option key={p.id} value={p.id}>
                  {p.name}
                </option>
              ))}
            </select>
          </label>
          {toggle('enabled', 'Enable scheduled task')}
        </div>
      </div>
      <footer>
        {job.id && (
          <button
            className="removeJob"
            onClick={() => {
              if (confirm('Remove this schedule?')) run('job', { id: job.id, remove: true, base }, close)
            }}
          >
            Remove
          </button>
        )}
        <span className="spacer" />
        <button onClick={close}>Cancel</button>
        <button
          className="primary"
          disabled={
            !draft.title.trim() ||
            (file
              ? !(draft.inputId > 0 && Number.isSafeInteger(draft.inputId))
              : !draft.time ||
                (repeat === 'weekly' && !days.length) ||
                (!date && !['daily', 'weekly'].includes(repeat)) ||
                (recurring && draft.endDate !== undefined && (!draft.endDate || draft.endDate < date))) ||
            draft === job
          }
          onClick={save}
        >
          Save
        </button>
      </footer>
    </dialog>
  )
}
function ScheduleCard({ job, app }) {
  const { open, events, go } = app
  const [editing, edit] = useState(false)
  const runs = events.filter((e) => e.topic === 'task.due' && e.metadata.job.id === job.id)
  const [selected, select] = useState()
  const last = runs.find((e) => e.id === selected) || runs[0]

  const repeat = job.repeat ?? (job.days.length === 7 ? 'daily' : 'weekly')
  const cadence =
    repeat === 'weekly'
      ? job.days.map((i) => ['Sun', 'Mon', 'Tue', 'Wed', 'Thu', 'Fri', 'Sat'][i]).join(', ')
      : repeat === 'once'
        ? job.date
        : repeat === 'daily'
          ? 'Daily'
          : (repeat === 'monthly' ? 'Monthly' : 'Yearly') + ' from ' + job.date
  return (
    <section className="panel scheduleCard">
      <div className="jobControls">
        <Clock3 />
        <div className="grow">
          <strong>{job.title}</strong>
          <sub>
            {repeat === 'file'
              ? 'File changes · Input #' + job.inputId
              : cadence + ' · ' + job.time + ' ' + (job.timeZone || zone)}
            {job.endDate ? ' · Ends ' + job.endDate : ''} ·{' '}
            {app.projects.find((p) => p.id === job.target)?.name}
          </sub>
        </div>
        {!job.enabled && <span className="tag">Paused</span>}
        <button className="secondary" onClick={() => edit(true)}>
          Edit
        </button>
      </div>
      {last && (
        <div className="jobControls">
          {runs.length > 1 && (
            <select aria-label="Run history" value={last.id} onChange={(e) => select(Number(e.target.value))}>
              {runs.map((event) => (
                <option key={event.id} value={event.id}>
                  {event.created}
                </option>
              ))}
            </select>
          )}
          <button className="quiet" onClick={() => open({ type: 'trace', id: last.id })}>
            Run #{last.id}
            <ArrowUpRight />
          </button>
          <ChatButton event={last} go={go} />
        </div>
      )}
      {editing && <Job app={app} job={job} close={() => edit(false)} />}
    </section>
  )
}
export default function Scheduled({ app }) {
  const [adding, add] = useState(app.project === 'new'),
    [showDreams, show] = useState(false)
  const { run, open, options: o, go, notify } = app
  const enabled = app.schedules.some((job) => job.enabled)
  const runs = app.events.filter((event) => event.topic === 'dream.run')
  return (
    <div className="stack">
      <header>
        <h2>Scheduled tasks</h2>
        <button className="primary" disabled={adding} onClick={() => add(true)}>
          New job
        </button>
      </header>
      <p>
        Runs use the selected time zone. With a regular model, each run can propose actions. Without one,
        short single-line instructions become tasks.
      </p>
      {adding && (
        <Job
          app={app}
          close={() => add(false)}
          job={{
            title: '',
            target: o.fallback,
            repeat: 'daily',
            date: new Date().toLocaleDateString('sv-SE'),
            enabled: true,
            time: '09:00',
            days: [0, 1, 2, 3, 4, 5, 6]
          }}
        />
      )}
      {app.jobs.map((j) => (
        <ScheduleCard key={j.id + app.jobBase} job={j} app={app} />
      ))}

      <section className="panel job">
        <header>
          <h2>
            <Moon />
            Dreamer <span className={enabled ? 'tag purple' : 'tag'}>{enabled ? 'Enabled' : 'Disabled'}</span>
          </h2>

          <button className="secondary" aria-expanded={showDreams} onClick={() => show(!showDreams)}>
            {showDreams ? 'Show less' : 'Show more'}
          </button>
        </header>
        {showDreams && (
          <>
            <p>
              Nightly jobs start on the first check after midnight (
              {Intl.DateTimeFormat().resolvedOptions().timeZone}). Run now queues all enabled jobs in order,
              even if they ran today.
            </p>
            {app.schedules.map((job) => {
              const latest = runs.find((e) => e.metadata.name === job.name)
              return (
                <div className="row" key={job.name}>
                  <button
                    className={'switch ' + (job.enabled ? 'on' : '')}
                    role="switch"
                    aria-label={job.name}
                    aria-checked={job.enabled}
                    onClick={() => run('schedule', { ...job, enabled: !job.enabled, base: app.scheduleBase })}
                  >
                    <span />
                  </button>
                  <div className="grow">
                    <div className="inline">
                      <strong>{job.name[0].toUpperCase() + job.name.slice(1)}</strong>
                      <sub>{job.cadence}</sub>
                    </div>
                    <sub>{job.description}</sub>
                  </div>
                  {latest && (
                    <button className="secondary" onClick={() => open({ type: 'trace', id: latest.id })}>
                      #{latest.id} · {latest.action || (latest.state === 'agent' ? 'queued' : latest.state)}{' '}
                      <ArrowUpRight />
                    </button>
                  )}
                </div>
              )
            })}
          </>
        )}
        {showDreams && (
          <div className="jobControls">
            <button
              className="primary"
              disabled={!enabled}
              aria-label="Run Dreamer now"
              onClick={() =>
                run('dreams', {}, (queued) =>
                  notify(queued ? 'Dreaming queued' : 'Enable a Dreamer job first')
                )
              }
            >
              <Play />
              Run now
            </button>
            <button className="secondary" onClick={() => go('Settings', 'Dreamer')}>
              <Moon />
              Dreamer settings
            </button>
            {!enabled && <sub>Enable a job above to run Dreamer.</sub>}
          </div>
        )}
      </section>
    </div>
  )
}
