import { inputSearch } from './input-search.js'
import { activeModels } from './models.js'
import { runAgents } from './agents.js'
import { chatSystem } from './prompts.js'
import { extraNames, inspectWorkspace } from './workspace-tools.js'
import { digest, decide } from './policy.js'
import { keyContext } from './workspace.js'
import { outputs, validateOutput } from './connectors.js'

export const localCommand =
  /^(?:(?:tasks|projects|tools|approvals)\??$|(?:task|done|note|remember|schedule(?=\s+\d\d:\d\d\s)|read|fact:|preference:|correction:)\s)/i
const schemas = {
  'schedules.create':
    'project=@config,target=project id,title=instructions up to 4000 characters,time=HH:MM,repeat=once/daily/weekly/monthly/yearly,date=YYYY-MM-DD start (required for once/monthly/yearly),days=weekday numbers Sunday 0 to Saturday 6 for weekly,optional endDate=inclusive YYYY-MM-DD for repeats (omit for never),timeZone=IANA zone,newChat=boolean for a fresh chat per run',
  'projects.add_task': 'project,title',
  'projects.complete_task': 'project,title (exact open task text without metadata)',
  'projects.add_note': 'project,title',
  'memory.add': 'project=@memory,title',
  'email.send': 'to,title,body',
  'calendar.create': 'title,start,end (UTC ISO including milliseconds)',
  'files.create': 'name,body',
  'folders.create': 'name'
}
export function capabilities(app) {
  const config = app.options()
  const list = [
    'schedules.create',
    'projects.add_task',
    'projects.complete_task',
    'projects.add_note',
    'memory.add'
  ]
    .filter((tool) => config[tool] !== 'off')
    .map((tool) => ({ tool, fields: schemas[tool] }))
  for (const c of app.files.connections()) {
    if (!c.enabled) continue
    for (const tool of outputs[c.type] || []) {
      if (c.type === 'mail' && !c.smtp) continue
      if (c[tool] === 'off') continue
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
      capabilities(app)
        .map((c) => [c.name, c.tool].filter(Boolean).join(' · '))
        .join('\n') || 'No outputs enabled.'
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
export async function assistantTurn(live, event) {
  const { app, b } = live
  const meta = JSON.parse(event.metadata)
  const history = b
    .all(
      `SELECT e.id,e.metadata,o.state FROM events e LEFT JOIN operations o ON o.event=e.id
    WHERE e.topic='chat.received' AND e.id<? AND COALESCE(json_extract(e.metadata,'$.thread'),'main')=?
    ORDER BY e.id DESC LIMIT 16`,
      event.id,
      meta.thread
    )
    .reverse()
    .map((row) => {
      const steps = b.trace(row.id).steps
      return {
        user: JSON.parse(row.metadata).text.slice(0, 2000),
        assistant: steps.find((s) => s.reply)?.reply?.slice(0, 2000),
        tool: steps.find((s) => s.selected)?.selected?.tool,
        result: row.state
      }
    })
  const models = activeModels(app.files.connections())
  const options = app.options()
  const projects = [...app.files.projects(), '@memory']
  const grants = app.extraFiles()
  const extras = options.workspaceTools ? extraNames(grants) : []
  const connections = capabilities(app).filter((c) => c.connection)
  const binding = () =>
    modelSignature([app.options(), app.files.connections(), app.extraFiles(), app.files.projects()])
  const initial = binding()
  const eligible = () => {
    if (!options.chat || !app.modelActive(meta.model) || initial !== binding())
      throw Error('Workspace access changed')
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
    memory: options['memory.note'] !== 'off',
    task: options['projects.create_task'] !== 'off',
    eligible,
    search: inputSearch(app, event.id, models, meta.project),
    actions: {
      options,
      connections,
      extras,
      binding: initial,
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
      inspect: (name, args, approved) =>
        inspectWorkspace(
          app,
          live.home,
          extras.length ? [...projects, '@extra'] : projects,
          name,
          args,
          approved
        ),
      validate: (call) => {
        if (decide(options, 'pa', call) === 'off') throw Error('Invalid proposal')
      },
      // Batch preflight shares staging's argument validation, so a malformed
      // output is rejected before any consequential call. Staging and delivery
      // revalidate independently.
      validateOutput: (connectionId, call) => {
        const c = app.files.connections().find((x) => x.id === connectionId)
        if (!c) throw Error('Output disabled')
        validateOutput(c, call)
      },
      // Batch validation and staging share one policy decision.
      effectivePolicy: (proposal) =>
        proposal.connection
          ? live.outputPolicy(proposal.connection, proposal.call)
          : app.planCall(event, 'pa', proposal.call).policy,
      approvalBlocked: () => app.approvalBlocked(event),
      // Single and batched calls share this execution path.
      submit: async (proposals) => {
        let staged
        try {
          staged = live.stageProposals(event, proposals, 'pa')
          app.flushWrites()
        } catch (error) {
          if (!error.approvalPending) throw error
          // One owner decision per input: the action is not queued.
          return 'held'
        }
        // Allow-mode outputs are delivered only after the staging transaction commits.
        for (const entry of staged)
          if (entry?.policy === 'allow') entry.result = await live.review(entry.token, true)
        return staged
      }
    }
  })
}
