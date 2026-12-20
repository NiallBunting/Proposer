import { available, pluginTools } from './plugins.js'
import { chatHistory } from './chat-history.js'
import { bindFile } from './jobs.js'
import { turnContext } from './settings.js'
import { toolCatalog } from './tool-catalog.js'
import { inputSearch } from './input-search.js'
import { activeModels } from './models.js'
import { runAgents } from './agents.js'
import { chatSystem } from './prompts.js'
import { checkInspection, extraNames, inspectWorkspace } from './workspace-tools.js'
import { digest, decide, proposalError } from './policy.js'
import { keyContext } from './workspace.js'
import { outputs } from './connectors.js'

export const localCommand =
  /^(?:(?:tasks|projects|tools|approvals)\??$|(?:task|done|note|remember|watch(?=\s+(?:input\s*#?|#)\d+\s)|schedule(?=\s+\d\d:\d\d\s)|read|fact:|preference:|correction:)\s)/i
const schemas = {
  'email.send': 'to,title,body',
  ...Object.fromEntries(
    Object.entries(pluginTools).map(([name, t]) => [name, t.hint || Object.keys(t.fields).join(',')])
  ),
  'files.edit': 'before,after',
  'files.create': 'name,body',
  'folders.create': 'name'
}
// Internal tools come directly from the shared schemas. Only connected
// outputs need a separate entry per enabled destination.
export function capabilities(app, watchedId) {
  const list = []
  for (const c of app.files.connections()) {
    if (!c.enabled) continue
    for (const tool of outputs[c.type] || []) {
      if (tool === 'files.edit' && c.id !== watchedId) continue
      if (c.type === 'mail' && !c.smtp) continue
      if (!available(c, tool) || c[tool] === 'off') continue
      // The mode decides approval: Ask waits for the owner, Allow runs immediately.
      list.push({ tool, fields: schemas[tool], connection: c.id, name: c.name, mode: c[tool] || 'ask' })
    }
  }
  return list
}
function read(files, id, file) {
  if (
    !files.inventory(id).some((e) => e.file === file && e.editable) ||
    (id !== '@memory' && !files.projects().includes(id))
  )
    throw Error('Unknown workspace document')
  return files.read(file, id)
}
export function localTurn(app, event, meta) {
  const text = meta.text.trim()
  const project = meta.project || app.options().fallback
  const answer = (reply) => {
    app.bus.log(event.id, { actor: 'pa', reply })
  }
  const watch = /^watch\s+(?:input\s*#?|#)(\d+)\s+([\s\S]+)$/i.exec(text)
  if (watch) {
    const inputId = Number(watch[1])
    const binding = bindFile(app, inputId, project)
    if (!binding) return answer('Choose a retained file input from an enabled watcher in this project.')
    const call = {
      tool: 'schedules.create',
      project: '@config',
      target: project,
      repeat: 'file',
      inputId,
      title: watch[2],
      ...binding
    }
    if (decide(app.options(), 'pa', call) === 'off')
      return answer('Check schedule permissions and use up to 4000 characters.')
    answer(
      'Schedule for future edits to the file from Input #' +
        inputId +
        ' in ' +
        project +
        '. Each run has its own output permissions.'
    )
    return call
  }
  if (/^schedule\s/i.test(text)) {
    const [, time, title] = /^schedule\s+(\d\d:\d\d)\s+(.+)$/i.exec(text) || []
    const call = {
      tool: 'schedules.create',
      project: '@config',
      target: project,
      time,
      title,
      days: [0, 1, 2, 3, 4, 5, 6]
    }
    if (decide(app.options(), 'pa', call) === 'off')
      return answer('Check schedule permissions and use schedule HH:MM followed by a task.')
    answer(
      'Schedule a daily task in ' +
        project +
        ' at ' +
        time +
        ' local time. Each run uses the enabled model or proposes a task locally.'
    )
    return call
  }
  const match = /^(task|done|note|remember)\s+(.+)$/i.exec(text)
  if (match) {
    const tool = {
      task: 'projects.add_task',
      done: 'projects.complete_task',
      note: 'projects.add_note',
      remember: 'memory.add'
    }[match[1].toLowerCase()]
    const call = { tool, project: tool === 'memory.add' ? '@memory' : project, title: match[2].trim() }
    if (decide(app.options(), 'pa', call) === 'off') {
      answer('This action is unavailable or the text is too long.')
      return
    }
    if (
      tool === 'projects.complete_task' &&
      app.files.tasks(project).filter((t) => t.text.split(' <!--')[0] === call.title).length !== 1
    ) {
      answer('I need the exact title of one open task in ' + project + '.')
      return
    }
    const verb = {
      'projects.complete_task': 'Mark task complete',
      'projects.add_task': 'Create task',
      'projects.add_note': 'Add note',
      'memory.add': 'Add to personal memory'
    }[tool]
    answer(verb + (tool === 'memory.add' ? '' : ' in ' + project) + '.')
    return call
  }
  if (/^tasks\??$/i.test(text))
    return answer(
      app.files
        .tasks()
        .map((t) => t.project + ' · ' + t.text.split(' <!--')[0])
        .join('\n') || 'No open tasks.'
    )
  if (/^projects\??$/i.test(text)) return answer(app.files.projects().join('\n'))
  if (/^approvals\??$/i.test(text)) return answer(app.pending().length + ' pending.')
  if (/^tools\??$/i.test(text))
    return answer(
      toolCatalog({
        projects: [...app.files.projects(), '@memory'],
        options: app.options(),
        connections: capabilities(app),
        bash: process.platform === 'darwin',
        jev: !!activeModels(app.files.connections()).readers.jev
      })
        .map(({ label, status }) => label + ' · ' + status)
        .join('\n')
    )
  if (/^read /i.test(text)) {
    const [, id, file] = /^read\s+(\S+)\s+(.+)$/i.exec(text) || []
    try {
      return answer(read(app.files, id, file) || 'Empty document.')
    } catch {
      return answer('Try read inbox PROJECT.md, read @memory MEMORY.md or list projects.')
    }
  }
  if (/^(fact|preference|correction):/i.test(text))
    return answer('Saved in this chat. Dreamer can review explicit declarations when chat review is enabled.')
  answer(
    'Try projects, tasks, approvals, tools, read @memory MEMORY.md, task, done, note or remember. In Settings → Models, enable a regular model for chat.'
  )
}

export const modelSignature = (c) => digest(JSON.stringify(c))
export function turnPolicy(app) {
  const options = app.options()
  const signature = (config) =>
    modelSignature([turnContext(config), app.files.connections(), app.extraFiles(), app.files.projects()])
  const binding = signature(options)
  function refresh() {
    const current = app.options()
    if (signature(current) !== binding) return false
    // The agent and its validators share this turn's options object.
    Object.assign(options, current)
    return true
  }
  return { options, binding, refresh }
}

// A failed chat may have already run a command or staged a child operation.
// Never infer that those effects are safe to repeat from a model's reply.
export function canRepeatChat(bus, id, steps) {
  return (
    !steps.some((s) => s.bash || s.toolCall?.name === 'bash' || s.outcome === 'Running approved bash') &&
    !bus.one('SELECT 1 FROM operations WHERE event=?', id) &&
    !bus.one('SELECT 1 FROM events WHERE parent=? OR origin=?', id, 'retry/' + id) &&
    !bus.one("SELECT 1 FROM interviews WHERE event=? AND pending!='[]'", id)
  )
}

export function canRetryChat(bus, event, steps) {
  const last = steps.at(-1)
  return (
    event.topic === 'chat.received' &&
    event.state === 'done' &&
    !!event.metadata.model &&
    !!event.metadata.text &&
    last?.actor === 'pa' &&
    !!last.error &&
    canRepeatChat(bus, event.id, steps)
  )
}

export async function assistantTurn(live, event) {
  const { app, b } = live
  const meta = JSON.parse(event.metadata)
  const { history, afterReply } = chatHistory(b, event, meta.thread ?? 'main')
  const models = activeModels(app.files.connections())
  const { options, binding, refresh } = turnPolicy(app)
  const projects = [...app.files.projects(), '@memory']
  const grants = app.extraFiles()
  const extras = options.workspaceTools ? extraNames(grants) : []
  const connections = capabilities(app)
  const eligible = () => {
    if (!options.chat || !app.modelActive(meta.model) || !refresh()) throw Error('Workspace access changed')
    return true
  }
  const request = meta.text || 'Continue only the last requested work, considering the recorded tool result.'
  const markdown = { ...keyContext(app.files) }
  for (const project of projects)
    markdown[project + '/PROJECT.md'] = app.files.read('PROJECT.md', project) || '(No description)'
  await runAgents({
    api: live.api,
    vault: live.vault,
    bus: b,
    id: event.id,
    models,
    projects,
    markdown,
    worker: true,
    system: chatSystem,
    source: event.topic,
    description: request,
    meta: { ...meta, worker: event.topic, name: meta.thread },
    eligible,
    search: inputSearch(app, event.id, models, meta.project),
    actions: {
      displayProject: meta.project || options.fallback,
      options,
      connections,
      extras,
      binding,
      bash: !options.sandbox || process.platform === 'darwin',
      context: {
        worker: event.topic,
        previousActivity: history,
        defaultProject: meta.project || options.fallback,
        connections,
        extraReadOnlyFiles: extras,
        timeZone: Intl.DateTimeFormat().resolvedOptions().timeZone,
        now: new Date().toISOString()
      },
      checkInspection: (name, args) =>
        checkInspection(app, live.home, extras.length ? [...projects, '@extra'] : projects, name, args),
      inspect: (name, args, approved) =>
        inspectWorkspace(
          app,
          live.home,
          extras.length ? [...projects, '@extra'] : projects,
          name,
          args,
          approved
        ),
      bindFile: (id, target) => bindFile(app, id, target),
      validate: (call) => {
        if (decide(options, 'pa', call) === 'off') throw Error(proposalError(call, options))
      },
      // Batch preflight shares staging's argument validation, so a malformed
      // output is rejected before any consequential call. Staging and delivery
      // revalidate independently.
      validateOutput: (connectionId, call) => {
        const c = app.files.connections().find((x) => x.id === connectionId)
        if (!c) throw Error('Output disabled')
        live.checkOutput(c, call, event, false)
      },
      // Batch validation and staging share one policy decision.
      effectivePolicy: (proposal) =>
        proposal.connection
          ? live.outputPolicy(proposal.connection, proposal.call)
          : app.planCall(event, 'pa', proposal.call).policy,
      approvalBlocked: () => app.approvalBlocked(event),
      // Single and batched calls share this execution path.
      submit: async (proposals, replacement) => {
        let staged
        try {
          staged = live.stageProposals(event, proposals, 'pa', replacement)
          app.flushWrites()
        } catch (error) {
          if (!error.approvalPending) throw error
          // One owner decision per input: the action is not queued.
          return 'held'
        }
        // Allow-mode outputs are delivered only after the staging transaction commits.
        for (const entry of staged) if (entry?.policy === 'allow') await live.deliverAllowed(entry)
        return staged
      }
    }
  })
  afterReply()
}
