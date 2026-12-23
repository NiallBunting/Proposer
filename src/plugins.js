// Renderer-safe declarations. Executable handlers live only in the host.
const string = (maxLength) => ({ type: 'string', minLength: 1, maxLength })
const search = (provider) => ({
  label: 'Search with ' + provider,
  description:
    'Send a search query to ' +
    provider +
    '. Use search_inputs with the returned input number, then ask the reader.',
  fields: { query: string(500) },
  result: 'input'
})

export const searchTools = ['browser.keenable', 'browser.brave', 'browser.duckduckgo']

const calendar = {
  name: 'Calendar',
  trigger: { label: 'Calendar change', interval: 60 },
  schema: 'CalDAV or iCal feed additions, changes and removals. Calendar text stays in quarantine.',
  fields: {
    kind: {
      label: 'Calendar type',
      choices: { caldav: 'CalDAV · read and create', ical: 'iCal feed · read-only' }
    },
    url: { label: 'CalDAV calendar collection URL', placeholder: 'https://example.com/calendars/me/work/' },
    user: { label: 'Username' }
  },
  settings: {
    calendarHorizonDays: {
      title: 'Read ahead',
      label: 'Read ahead (days)',
      unit: 'days',
      min: 0,
      max: 3650,
      initial: 90,
      desc: 'Pull up to 25 upcoming events per check within this horizon. Set to 0 to disable.'
    }
  },
  tools: {
    'calendar.query': {
      label: 'Query calendar',
      description:
        'Read live appointments overlapping start (inclusive) to end (exclusive), YYYY-MM-DD in an IANA timeZone, up to 31 days. Use search_inputs with the returned input number and ask the reader for the agenda. A failed query means availability is unknown.',
      fields: { start: string(10), end: string(10), timeZone: string(64) },
      hint: 'start,end (YYYY-MM-DD, exclusive end),timeZone (IANA)',
      result: 'input'
    },
    'calendar.create': {
      label: 'Create event',
      description:
        'Create a calendar event through the selected connection. Times use UTC ISO with milliseconds.',
      fields: { title: string(200), start: string(30), end: string(30) },
      hint: 'title,start,end (UTC ISO including milliseconds)'
    }
  }
}

const browser = {
  name: 'Browser',
  trigger: { label: 'Page change', interval: 300, field: 'url', test: 'Test page' },
  settings: {
    browserWatchTimeout: {
      title: 'Page watch timeout',
      label: 'Timeout (seconds)',
      unit: 'seconds',
      initial: 20,
      min: 1,
      max: 60,
      desc: 'Time allowed for each page check, including redirects.'
    }
  },
  identity: ['provider'],
  destination: 'name',
  schema:
    'Watch a public HTTPS page for changes to its text. The first check sets a baseline. Leave the URL blank to use just the tools. Pages and search results stay in quarantine.',
  fields: {
    url: { label: 'Page to watch (optional)', placeholder: 'https://example.org/news' },
    allowHosts: { label: 'Allowed page domains (optional)', placeholder: 'example.org, example.com' },
    denyHosts: { label: 'Blocked page domains (optional)', placeholder: 'private.example.org' },
    provider: { label: 'Search key for', choices: { brave: 'Brave', keenable: 'Keenable' } }
  },
  credential: 'Search API key (optional)',
  help: 'Page rules include subdomains. Blocked domains take priority. Search queries go to the selected service independently of page rules. DuckDuckGo and public Keenable need no key. Brave requires a key. After a failed search, another allowed provider on this connection may receive the same query. Ask requires fresh approval. Use a second connection for another key.',
  tools: {
    'browser.read': {
      label: 'Read page',
      description:
        'Read a public HTTPS page as text. Use search_inputs with the returned input number, then ask the reader.',
      fields: { url: string(2000) },
      result: 'input'
    },
    'browser.duckduckgo': search('DuckDuckGo'),
    'browser.keenable': search('Keenable'),
    'browser.brave': { ...search('Brave'), requiresKey: 'brave' }
  }
}

// Registration is static so workspace data cannot introduce new code or tool names.
export function registerPlugins(entries) {
  const registry = Object.create(null)
  const reserved = new Set([
    'mail',
    'model',
    'watcher',
    'workspace',
    'proposer',
    'email',
    'files',
    'folders',
    'projects',
    'memory',
    'notify',
    'schedules'
  ])
  for (const [type, p] of entries) {
    if (!/^[a-z][a-z0-9]*$/.test(type) || reserved.has(type) || Object.hasOwn(registry, type))
      throw Error('Invalid or duplicate plugin: ' + type)
    for (const key of Object.keys(p.fields)) {
      if (
        !/^[a-z][a-zA-Z0-9]*$/.test(key) ||
        [
          'id',
          'type',
          'name',
          'description',
          'project',
          'enabled',
          'credential',
          'interval',
          'constructor'
        ].includes(key)
      )
        throw Error('Invalid plugin field: ' + key)
    }
    if (p.trigger?.field && !Object.hasOwn(p.fields, p.trigger.field)) throw Error('Unknown trigger field')
    for (const key of Object.keys(p.settings ?? {}))
      if (!key.startsWith(type) || key.endsWith('Interval')) throw Error('Invalid plugin setting: ' + key)
    for (const [name, t] of Object.entries(p.tools)) {
      if (!name.startsWith(type + '.') || !/^\w+\.[a-z][a-z0-9_]*$/.test(name))
        throw Error('Invalid plugin tool: ' + name)
      for (const [key, spec] of Object.entries(t.fields)) {
        if (
          !/^[a-z][a-zA-Z0-9]*$/.test(key) ||
          ['connection', 'tool', 'reason', 'constructor'].includes(key) ||
          spec.type !== 'string' ||
          !Number.isInteger(spec.maxLength) ||
          spec.maxLength < 1
        )
          throw Error('Invalid tool argument: ' + key)
      }
    }
    registry[type] = p
  }
  return Object.freeze(registry)
}
export const plugins = registerPlugins([
  ['calendar', calendar],
  ['browser', browser]
])
export function hasTrigger(c) {
  const plugin = plugins[c.type]
  if (!plugin) return true
  return !!plugin.trigger && (!plugin.trigger.field || !!c[plugin.trigger.field])
}
export const pluginTools = Object.fromEntries(Object.values(plugins).flatMap((p) => Object.entries(p.tools)))
export const pluginSettings = Object.assign({}, ...Object.values(plugins).map((p) => p.settings))
export function available(c, tool) {
  const key = pluginTools[tool]?.requiresKey
  return !key || (c.provider === key && !!c.credential)
}
