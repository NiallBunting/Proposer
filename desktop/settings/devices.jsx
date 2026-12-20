import React from 'react'
import { Plus } from 'lucide-react'
import qrcode from 'qrcode-generator'
import { Row } from './controls.jsx'

function Permission({ id, enabled, label, action, send, warning }) {
  if (enabled) return <button onClick={() => send('disable' + action, id)}>Disable {label}</button>
  return (
    <button
      className="secondary"
      onClick={() => {
        if (confirm('Allow Android ' + id.slice(0, 12) + ' to ' + warning)) send('enable' + action, id)
      }}
    >
      Enable {label}
    </button>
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
export default function DeviceSettings({ app: { devices: d, run, sample } }) {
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
            {!d.session && d.expanded && !d.pairing && (
              <>
                <Permission
                  id={id}
                  enabled={d.reviewers.includes(id)}
                  label="approvals"
                  action="Review"
                  send={send}
                  warning="view held text and exact tool requests, share sender information and approve or reject actions including file edits and external sends?"
                />
                <Permission
                  id={id}
                  enabled={d.originals.includes(id)}
                  label="originals"
                  action="Originals"
                  send={send}
                  warning="read all retained and future original emails, sender addresses, watched file paths, contents and diffs, calendar changes and tool inputs in this workspace? This can include private information. Disabling access cannot recall data already viewed."
                />
              </>
            )}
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
