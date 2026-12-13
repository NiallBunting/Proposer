import { mode, project, tools } from './policy.js'

export function settings(config, projects) {
  const defaults = {
    keepRunning: false,
    showMemory: true,
    eventDays: 0,
    conversationDays: 0,
    email: true,
    chat: true,
    fallback: project,
    dreamChats: false,
    dream: project,
    daily: false,
    hour: 8,
    sender: true
  }
  const values = {}
  for (const [name, fallback] of Object.entries(defaults)) {
    const value = Object.hasOwn(config, name) ? config[name] : fallback
    if (
      typeof value !== typeof fallback ||
      (name === 'fallback' && !projects.includes(value)) ||
      (typeof value === 'string' && value !== '' && !projects.includes(value)) ||
      (['eventDays', 'conversationDays'].includes(name) &&
        (!Number.isInteger(value) || value < 0 || value > 3650)) ||
      (name === 'hour' && (!Number.isInteger(value) || value < 0 || value > 23))
    )
      throw Error('Invalid setting ' + name)
    values[name] = value
  }
  for (const key of Object.keys(tools)) values[key] = mode(config, key)
  return values
}

export function attached(options, actor, target) {
  if (actor === 'proposer') return options.email
  if (actor === 'pa') return options.chat
  return actor === 'dream' && (target === '@memory' || options.dream === target)
}
