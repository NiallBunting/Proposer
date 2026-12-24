import {
  waitTools,
  actionTools,
  connectionTools,
  inspections,
  proposerTools,
  readerTools
} from './tool-definitions.js'
import { internal, outputs } from './tool-names.js'

const external = Object.values(outputs).flat()
const keys = {
  ...internal,
  create_task: 'projects.create_task',
  capture_observation: 'memory.note',
  memory_note: 'memory.note', // Historical calls only.
  ...Object.fromEntries(external.map((key) => [key.replace('.', '_'), key]))
}

// Both model function names and local policy keys appear in chat history.
export function toolGroup(name) {
  if (typeof name !== 'string') return 'proposer'
  const key = Object.hasOwn(keys, name) ? keys[name] : name
  if (Object.hasOwn(inspections, name) || key.startsWith('workspace.')) return 'workspace'
  return Object.keys(outputs).find((group) => outputs[group].includes(key)) || 'proposer'
}

export function toolLabel(name) {
  return Object.hasOwn(keys, name) ? keys[name] + ' (' + name + ')' : name
}

// Documentation only. Build the complete reference from the same schemas as
// live requests, including tools that have no eligible connection right now.
export function toolCatalog({ options, projects, connections, extras = [], bash, jev }) {
  const schemas = [
    ...proposerTools({
      projects,
      jev: true,
      memory: true,
      task: true,
      taskMode: options['projects.create_task']
    }),
    ...actionTools({
      projects,
      options: { workspaceTools: true, sandbox: options.sandbox, widgetScript: options.widgetScript },
      catalogOptions: options,
      connections: [],
      extras,
      bash: true
    }),
    ...waitTools({ approval: true, event: true }),
    ...connectionTools()
  ]
  return schemas.map(({ function: fn }) => {
    const name = fn.name
    const key = keys[name] || inspections[name]?.key
    let status = options[key] || 'Enabled'
    if (name === 'wait_for_event') status = options['schedules.create'] === 'off' ? 'off' : 'PA · Ask'
    else if (name === 'wait_for_approval') status = 'While a decision is pending'
    else if (external.includes(key)) {
      const targets = connections.filter((c) => c.tool === key)
      status = targets.map((c) => c.name + ' · ' + c.mode).join(', ') || 'No enabled connection'
    } else if (Object.hasOwn(readerTools, name)) {
      status =
        options['reader.' + name] === false
          ? 'off'
          : name === 'systemone' && !jev
            ? 'Needs Jev'
            : 'Requires an input'
    } else if (Object.hasOwn(inspections, name) || key?.startsWith('workspace.')) {
      if (key?.startsWith('workspace.') && status === 'askOutside') status = 'Ask for outside'
      if (key?.startsWith('workspace.') && status === 'ask') status = 'Ask for all'
      if (!options.workspaceTools) status = 'off'
      else if (name === 'bash' && !bash && options.sandbox) status = 'Unavailable on this platform'
    }
    return { fn, label: toolLabel(name), status }
  })
}
