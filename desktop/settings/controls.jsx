import React, { useState, useEffect } from 'react'

export function Switch({ label, on, change }) {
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
export function Row({ title, desc, children }) {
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
export function outputAccess(options, key, enabled = true) {
  if (!enabled || options[key] === 'off' || (key === 'widgetScript' && options['notify.draw'] === 'off'))
    return 'No agent access'
  if (key === 'files.edit') return 'Proposer · current watched input only'
  const roles = ['Proposer', 'Scheduled']
  if (key !== 'memory.add' || options['memory.maintain'] !== 'off') roles.push('Dreamer')
  if (options.chat) roles.push('PA chat')
  return roles.join(' · ')
}

export function Policy({ label, value, change }) {
  return (
    <select aria-label={label} value={value} onChange={(e) => change(e.target.value)}>
      <option value="ask">Ask</option>
      {label !== 'memory.note' && <option value="allow">Allow</option>}
      <option value="off">Off</option>
    </select>
  )
}
export function Tabs({ tab, set, pages = ['General', 'Inputs'] }) {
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
export function NumberSetting({ value, save, title, desc, label, unit, min, max }) {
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
