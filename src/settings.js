import { plugins, pluginSettings } from './plugins.js'
import { memoryCaps, mode, project, tools } from './policy.js'
import { inspections, readerTools } from './prompts.js'
import { defaultPersona } from './workspace.js'

const pollDefaults = {
  mail: 60,
  watcher: 10,
  ...Object.fromEntries(
    Object.entries(plugins)
      .filter(([, p]) => p.trigger)
      .map(([type, p]) => [type, p.trigger.interval])
  )
}
export const defaultModelTimeoutMinutes = 20
export function settings(config, projects, connections = []) {
  // Preserve a disabled Text tool when upgrading to Ask.
  if (!Object.hasOwn(config, 'reader.ask') && Object.hasOwn(config, 'reader.text'))
    config = { ...config, 'reader.ask': config['reader.text'] }
  const defaults = {
    workspaceTools: true,
    ...Object.fromEntries(Object.keys(readerTools).map((name) => ['reader.' + name, true])),

    keepRunning: false,
    showMemory: true,
    modelTimeoutMinutes: defaultModelTimeoutMinutes,
    proposalLimit: 2,
    toolBudget: 32,
    ...Object.fromEntries(Object.entries(pluginSettings).map(([key, s]) => [key, s.initial])),
    eventDays: 0,
    conversationDays: 0,
    email: true,
    chat: true,
    fallback: project,
    dreamChats: false,
    dreamMemoryLimit: memoryCaps['MEMORY.md'],
    dreamUserLimit: memoryCaps['USER.md'],
    dreamerPrompt: defaultPersona,
    sender: true
  }
  // Older installations stored polling on each source. Never increase the
  // frequency of a legacy source when they first share one interval.
  for (const [type, seconds] of Object.entries(pollDefaults)) {
    const old = connections
      .filter(
        (c) => c.type === type && Number.isInteger(c.interval) && c.interval >= 5 && c.interval <= 86400
      )
      .map((c) => c.interval)
    defaults[type + 'Interval'] = old.length ? Math.max(...old) : seconds
  }
  // A wait stored on individual watchers becomes one shared quiet period. Keep
  // the longest legacy wait so no source is processed sooner than it used to be.
  const oldWaits = connections
    .filter((c) => c.type === 'watcher' && Number.isInteger(c.delay) && c.delay >= 0 && c.delay <= 86400)
    .map((c) => c.delay)
  defaults.watcherDelay = oldWaits.length ? Math.max(...oldWaits) : 120
  const values = {}
  for (const [name, fallback] of Object.entries(defaults)) {
    const value = Object.hasOwn(config, name) ? config[name] : fallback
    if (
      typeof value !== typeof fallback ||
      (name.endsWith('Interval') && (!Number.isInteger(value) || value < 5 || value > 86400)) ||
      (name === 'proposalLimit' && (!Number.isInteger(value) || value < 1 || value > 10)) ||
      (name === 'toolBudget' && (!Number.isInteger(value) || value < 1 || value > 100)) ||
      (name === 'watcherDelay' && (!Number.isInteger(value) || value < 0 || value > 86400)) ||
      (typeof value === 'string' &&
        value !== '' &&
        name !== 'dreamerPrompt' &&
        !projects.includes(value) &&
        value !== project) ||
      (name === 'dreamerPrompt' && value.length > 65536) ||
      (['eventDays', 'conversationDays'].includes(name) &&
        (!Number.isInteger(value) || value < 0 || value > 3650)) ||
      (name === 'modelTimeoutMinutes' && (!Number.isInteger(value) || value < 1 || value > 1440)) ||
      (Object.hasOwn(pluginSettings, name) &&
        (!Number.isInteger(value) || value < pluginSettings[name].min || value > pluginSettings[name].max)) ||
      (['dreamMemoryLimit', 'dreamUserLimit'].includes(name) &&
        (!Number.isInteger(value) || value < 1 || value > 65536))
    )
      throw Error('Invalid setting ' + name)
    values[name] = value
  }
  for (const { key } of Object.values(inspections)) {
    const value = Object.hasOwn(config, key) ? config[key] : 'allow'
    if (![true, false, 'off', 'ask', 'allow'].includes(value)) throw Error('Invalid setting ' + key)
    values[key] = typeof value === 'boolean' ? (value ? 'allow' : 'off') : value
  }
  values.widgetScript = config.widgetScript ?? 'ask'
  if (!['ask', 'allow', 'off'].includes(values.widgetScript)) throw Error('Invalid widget script permission')
  for (const key of Object.keys(tools)) values[key] = mode(config, key)
  return values
}

// Tool modes are checked for each call. Keep context and disclosure settings
// stable across a model request, including sandbox and reader access.
const liveModes = new Set([
  ...Object.keys(tools),
  ...Object.values(inspections).map(({ key }) => key),
  'widgetScript',
  'modelTimeoutMinutes'
])
export function turnContext(options) {
  return Object.fromEntries(Object.entries(options).filter(([key]) => !liveModes.has(key)))
}

export function attached(options, actor, target) {
  if (actor === 'proposer') return options.email
  if (actor === 'pa') return options.chat
  return actor === 'dream' && target === '@memory'
}
