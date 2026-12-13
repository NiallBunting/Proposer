import React, { useState } from 'react'
import { Clock3, Moon, Play, ArrowUpRight } from 'lucide-react'

function Job({ job, app, custom = false, close }) {
  const [base] = useState(app.jobBase)
  const [draft, set] = useState(job)
  const { run, open, events, notify } = app
  const last = events.find((e) =>
    custom
      ? e.topic === 'task.due' && e.metadata.job.id === job.id
      : e.topic === 'dream.run' && e.metadata.name === job.name
  )
  const save = () =>
    custom
      ? run('job', { ...draft, base }, () => {
          close?.()
          notify('Schedule saved')
        })
      : run('schedule', { ...draft, base: app.scheduleBase }, () => notify('Schedule saved'))
  return (
    <section className="panel job">
      {custom ? (
        <>
          <header>
            <h2>
              <Clock3 />
              {job.id ? job.title : 'New scheduled task'}
            </h2>
            {close ? (
              <button onClick={close}>Cancel</button>
            ) : (
              <button
                onClick={() => {
                  if (confirm('Remove this recurring job?')) run('job', { id: job.id, remove: true, base })
                }}
              >
                Remove
              </button>
            )}
          </header>
          <div className="inline">
            <input
              aria-label="Scheduled task title"
              maxLength={200}
              placeholder="Task to create"
              value={draft.title}
              onChange={(e) => set({ ...draft, title: e.target.value })}
            />
            <select
              aria-label="Scheduled project"
              value={draft.target}
              onChange={(e) => set({ ...draft, target: e.target.value })}
            >
              {app.projects.map((p) => (
                <option key={p.id} value={p.id}>
                  {p.name}
                </option>
              ))}
            </select>
          </div>
        </>
      ) : (
        <>
          <header>
            <h2>
              <Moon />
              {job.name}
            </h2>
            <button
              className="secondary"
              onClick={() => run('dream', { name: job.name }, (id) => open({ type: 'trace', id }))}
            >
              <Play />
              Run now
            </button>
          </header>
          <p>{job.description}</p>
        </>
      )}
      <div className="jobControls">
        <button
          className={'switch ' + (draft.enabled ? 'on' : '')}
          role="switch"
          aria-label={custom ? 'Enable scheduled task' : job.name}
          aria-checked={draft.enabled}
          onClick={() => set({ ...draft, enabled: !draft.enabled })}
        >
          <span />
        </button>
        <input
          aria-label={(custom ? 'Task' : job.name) + ' time'}
          type="time"
          value={draft.time}
          onChange={(e) => set({ ...draft, time: e.target.value })}
        />
        <div className="days">
          {['Su', 'Mo', 'Tu', 'We', 'Th', 'Fr', 'Sa'].map((d, i) => {
            const active = draft.days.includes(i)
            return (
              <button
                key={d}
                aria-pressed={active}
                className={active ? 'chosen' : ''}
                onClick={() =>
                  set({ ...draft, days: active ? draft.days.filter((n) => n !== i) : [...draft.days, i] })
                }
              >
                {d}
              </button>
            )
          })}
        </div>
        <span className="spacer" />
        {last && (
          <button className="quiet" onClick={() => open({ type: 'trace', id: last.id })}>
            Last run · {last.created.slice(0, 10)}
            <ArrowUpRight />
          </button>
        )}
        <button
          className="secondary"
          disabled={
            (custom && !draft.title.trim()) ||
            !draft.days.length ||
            !draft.time ||
            JSON.stringify(draft) === JSON.stringify(job)
          }
          onClick={save}
        >
          Save
        </button>
      </div>
    </section>
  )
}
export default function Scheduled({ app }) {
  const [adding, add] = useState(app.project === 'new')
  const { run, open, config, options: o, projects, go } = app
  const change = (key, value) => run('settings', { key, value, base: config })
  return (
    <div className="stack">
      <header>
        <h2>Recurring tasks</h2>
        <button className="primary" disabled={adding} onClick={() => add(true)}>
          New job
        </button>
      </header>
      <p>
        Uses local time. A task due earlier today runs on the next check. Task creation follows Proposer →
        Outputs · {o['projects.add_task']}.
      </p>
      {adding && (
        <Job
          custom
          app={app}
          close={() => add(false)}
          job={{ title: '', target: o.fallback, enabled: true, time: '09:00', days: [0, 1, 2, 3, 4, 5, 6] }}
        />
      )}
      {app.jobs.map((j) => (
        <Job custom key={j.id + app.jobBase} job={j} app={app} />
      ))}

      <header>
        <h2>
          <Clock3 />
          Dreamer · {Intl.DateTimeFormat().resolvedOptions().timeZone}
        </h2>
        <button className="secondary" onClick={() => go('Settings', 'Dreamer')}>
          Dreamer settings
        </button>
      </header>
      <p>
        Jobs run once on each selected day at or after the local time while this workspace is active. Save
        each schedule to apply it.
      </p>
      {app.schedules.map((job) => (
        <Job key={job.name + app.scheduleBase} job={job} app={app} />
      ))}
      <section className="panel job">
        <header>
          <h2>Project summary</h2>
          <button
            className="secondary"
            disabled={!o.dream}
            onClick={() => run('tick', {}, (id) => open({ type: 'trace', id }))}
          >
            <Play />
            Run now
          </button>
        </header>
        <p>Update the selected project’s open task count daily. This schedule uses UTC.</p>
        <div className="jobControls">
          <button
            role="switch"
            aria-label="Daily project review"
            aria-checked={o.daily}
            className={'switch ' + (o.daily ? 'on' : '')}
            onClick={() => change('daily', !o.daily)}
          >
            <span />
          </button>
          <select
            aria-label="Review hour"
            value={o.hour}
            onChange={(e) => change('hour', Number(e.target.value))}
          >
            {Array.from({ length: 24 }, (_, i) => (
              <option key={i} value={i}>
                {String(i).padStart(2, '0')}:00 UTC
              </option>
            ))}
          </select>
          <select
            aria-label="Review project"
            value={o.dream}
            onChange={(e) => change('dream', e.target.value)}
          >
            {!o.dream && <option value="">Select project</option>}
            {projects.map((p) => (
              <option key={p.id} value={p.id}>
                {p.name}
              </option>
            ))}
          </select>
        </div>
      </section>
    </div>
  )
}
