import Connection, { blank, connectionAccess, types } from './settings/connection.jsx'
import Contacts from './settings/contacts.jsx'
import DeviceSettings from './settings/devices.jsx'
import { Switch, Row, Tabs, Policy, NumberSetting, outputAccess } from './settings/controls.jsx'
export { Waiting } from './settings/controls.jsx'
export { types }
import { plugins } from '../src/plugins.js'
import { toolIcons } from './tool-icons.js'
import { activeModels } from '../src/models.js'
import ToolCatalog from './tools.jsx'
import { readerTools, inspections, inputIntro } from '../src/tool-definitions.js'
import React, { useState } from 'react'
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
  MessageSquare,
  X
} from 'lucide-react'

export default function Settings({ app }) {
  const { connections, options: o, config, run, go, storage, open } = app
  const [prompts, setPrompts] = useState({})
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
        if (id === 'Prompts') run('prompts', {}, setPrompts)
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
                  desc="Edits are saved to prompts/dreamer/dreamer_agent.md. Dreamer maintains supporting knowledge under dreamer/ inside @memory."
                >
                  <button onClick={() => setPromptDraft({ base: o.dreamerPrompt, text: o.dreamerPrompt })}>
                    Edit prompt
                  </button>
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
                <Row
                  title="Prompt files"
                  desc="Edit the Markdown files in this workspace’s prompts folder. Restart Proposer to load your edits."
                >
                  <button onClick={() => run('revealPrompts')}>
                    Show prompts in Finder <FolderOpen />
                  </button>
                </Row>
                {toggle(
                  'reflections',
                  'Reflect on completed work',
                  'Review Proposer and Dreamer runs and each PA chat after an hour of silence. Workspace Edit permissions apply to SOUL.md and the prompts used. Open Self Reflection below the chat timer.'
                )}
                <p>
                  The proposer gets USER.md, SOUL.md, AGENT.md and MEMORY.md, plus PROJECT.md and TASKS.md for
                  eligible projects. The reader gets the original in a separate chat. Only checked answers and
                  text you approve reach the proposer.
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
                        desc="Every model response counts as one turn, however many independent calls it contains. Reader calls share this budget. Searches and workspace inspections have separate limits. Start a chat message with /finish to allow twice this many turns for that request."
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
                        approval checks still apply. Allow lets agents create review tasks with their own
                        wording. Saving a source memory note still requires approval.
                      </p>
                      <h3>Connected tools</h3>
                      {!connections.some((c) => c.type === 'mail') && (
                        <Row title="Send email" desc="email.send · Add an email connection with SMTP">
                          <button onClick={() => choose('+mail')}>Add email</button>
                        </Row>
                      )}
                      {connections.flatMap((c) =>
                        Object.entries(types[c.type].outputs)
                          .filter(([key]) => key !== 'calendar.create' || c.kind !== 'ical')
                          .map(([key, label]) => (
                            <Row
                              key={c.id + key}
                              title={label + ' · ' + c.name}
                              desc={key + ' · ' + connectionAccess(o, c, key)}
                            >
                              <button onClick={() => choose(c.id)}>
                                {c[key] || 'ask'} <ChevronRight />
                              </button>
                            </Row>
                          ))
                      )}
                      <h3>Internal tools</h3>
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
              value={promptDraft.text}
              onChange={(e) => setPromptDraft({ ...promptDraft, text: e.target.value })}
            />
            <footer style={{ display: 'flex', gap: 8 }}>
              <button
                className="primary"
                disabled={promptDraft.text === promptDraft.base}
                onClick={() => {
                  run(
                    'settings',
                    {
                      key: 'dreamerPrompt',
                      value: promptDraft.text,
                      base: config,
                      personaBase: promptDraft.base
                    },
                    () => setPromptDraft(null)
                  )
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
