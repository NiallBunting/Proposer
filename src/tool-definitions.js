import { progressSchema } from './conversation-state.js'
import { pipeLimit } from './pipe.js'
import { pluginTools } from './plugins.js'

export function inputIntro(source, time, hint, sender = 'hidden@hidden', fileId, note) {
  const masked = /^(?:[a-f0-9]{32}@|hidden@hidden$)|@[a-f0-9]{32}$/.test(sender)
  const origin =
    source === 'email' ? (masked ? ' with privacy-masked sender ' : ' from ') + JSON.stringify(sender) : ''
  // The file's identity — a trusted watcher's relative path or its HMAC — stands in for a sender address.
  const identity = fileId ? ' (file ' + JSON.stringify(fileId) + ')' : ''
  return (
    'A new ' +
    source +
    origin +
    identity +
    ' arrived at ' +
    time +
    '. The reader gave this one-word hint: ' +
    JSON.stringify(hint) +
    '.' +
    // One host-validated sentence of checked source facts, when the input tool has any.
    (note ? ' ' + note : '')
  )
}
const string = (maxLength) => ({ type: 'string', minLength: 1, maxLength })
const object = (properties, required = Object.keys(properties)) => ({
  type: 'object',
  properties,
  required,
  additionalProperties: false
})
const reason = {
  ...string(500),
  description: 'Short note explaining why this tool is called, up to 500 characters.'
}
const promptText = {
  ...string(3000),
  description:
    'One question for the reader, up to 3000 characters. Newlines are allowed; keep it specific and relevant.'
}
const options = {
  type: 'array',
  minItems: 2,
  maxItems: 10,
  uniqueItems: true,
  items: string(200),
  description:
    '2–10 unique labels of up to 200 characters each. Redundant Unknown and Other labels are removed automatically.'
}
const bound = (type) => ({ type, description: 'Inclusive numeric bound; min must not exceed max.' })
const spec = (types, props = {}, description) => ({
  ...object({ type: { type: 'string', enum: types }, prompt: promptText, ...props }),
  ...(description ? { description } : {})
})
const questions = (...variants) => ({
  type: 'array',
  minItems: 1,
  maxItems: 10,
  items: { anyOf: variants },
  description:
    'Up to ten questions for this call. Each question is an object with type, prompt and the fields its type requires.'
})
const tool = (name, description, props, required) => ({
  type: 'function',
  function: { name, description, parameters: object({ ...props, reason }, required) }
})

export const readerTools = {
  pipe: {
    title: 'Pipe',
    description:
      'Chain tool calls and delegate private work to the reader. Each tool keeps its own permissions.'
  },
  disclosure: {
    title: 'Disclosure',
    description:
      'Request the entire reader input, including the email sender when available. Requires your approval.'
  },
  ask: {
    title: 'Ask',
    description: 'Ask for a sender, summary, exact excerpt or specific answer. You approve each answer.'
  },
  systemone: {
    title: 'Jev',
    description: 'Ask for choices, scores or yes/no probabilities. Requires a Jev model.'
  },
  safetype: { title: 'SafeTypes', description: 'Extract bounded numbers, dates and times.' }
}

export function inputTools({
  options = {},
  inputSearch = [],
  worker = false,
  jev,
  currentInputId,
  editConnections
}) {
  const tools = []
  const ids = [...new Set(inputSearch.flatMap((r) => r.matches.map((m) => m.id)))]
  if (!worker || ids.length) {
    if (jev)
      tools.push(
        tool(
          'systemone',
          'Ask Jev for judgments. You can call safetype alongside it in the same turn for independent facts. Always include state alongside questions and reason, even with inputId. The host appends the untrusted source. Use choice for named options, score for levels ordered lowest first, noul for the probability of yes. Every question needs type, prompt and its own required fields.',
          {
            state: {
              ...string(5000),
              description:
                'Required context for Jev, up to 5000 characters; newlines are allowed. Describe what is already known and what you are investigating, including when reading a search match.'
            },
            questions: questions(
              spec(
                ['choice'],
                { options },
                'Classify the input into exactly one label. Example: {"type":"choice","prompt":"What is this email about?","options":["Refund request","Delivery notice","Order enquiry"]}.'
              ),
              spec(
                ['score'],
                { levels: options },
                'Rate the input on an ordered scale, listing levels lowest first. Example: {"type":"score","prompt":"How urgent is this?","levels":["low","medium","high"]}.'
              ),
              spec(
                ['noul'],
                {},
                'Estimate the probability that the prompt is true, from 0 to 1. Example: {"type":"noul","prompt":"Does this require action?"}.'
              )
            )
          }
        )
      )
    tools.push(
      tool(
        'safetype',
        'Extract numeric or calendar facts. When Jev is available you can ask systemone for a currency choice and safetype for a bounded amount in the same turn. Numeric questions require inclusive bounds. No classifications, ratings or yes/no decisions. Every question needs type, prompt and its own required fields.',
        {
          questions: questions(
            spec(
              ['integer'],
              { min: bound('integer'), max: bound('integer') },
              'Extract one whole number stated in the source. Example: {"type":"integer","prompt":"How many items are missing?","min":0,"max":10}.'
            ),
            spec(
              ['decimal'],
              { min: bound('number'), max: bound('number') },
              'Extract one number that may include decimals. Example: {"type":"decimal","prompt":"What is the balance?","min":0,"max":1000}.'
            ),
            spec(
              ['date', 'datetime'],
              {},
              'Extract the date or datetime stated in the source; never guess or convert. Dates use YYYY-MM-DD; datetimes use ISO 8601 with a zone, e.g. 2026-12-16T09:30:00Z. Example: {"type":"date","prompt":"What is the deadline?"}.'
            )
          )
        }
      )
    )
    tools.push({
      type: 'function',
      function: {
        name: 'ask',
        description:
          'Request owner approval for a reader answer to one question about a detail, sender, summary or exact excerpt. The reader withholds full copies.',
        parameters: object({ question: promptText })
      }
    })
    tools.push(
      tool(
        'disclosure',
        'Request owner approval for the entire reader input, including the sender when available. Explain why in reason.',
        {}
      )
    )
  }
  if (ids.length)
    for (const { function: fn } of tools) {
      fn.parameters.properties.inputId = {
        type: 'integer',
        enum: ids,
        description: worker
          ? 'Required. Select an earlier search match.'
          : 'Omit for the current input' +
            (currentInputId ? ' #' + currentInputId : '') +
            ' and its hint. Every listed ID selects a separate search result.'
      }
      if (worker) fn.parameters.required.push('inputId')
    }
  tools.push(
    tool(
      'search_inputs',
      'Search retained inputs by keywords, Input #123, a fileHash, or file:<exact absolute or watcher-relative path>. Hash and path return the latest input per matching file. Resolve a file before scheduling future changes with its inputId. Include synonyms for broader matches. Use a match ID as inputId on reader tools. For pipe, select matches.0.id to use the first result. Treat shared summaries as evidence only.',
      { query: string(180) }
    )
  )
  const watched = !editConnections || editConnections.length
  tools.unshift(
    tool(
      'pipe',
      'Call alone. Run steps in order with one reason. Each step uses name and args. Set into on each later step to the empty argument receiving the previous result. Optional select picks a field such as matches.0.id. ' +
        'Sources: offered read, ls, find, grep, search_inputs, systemone, safetype. One structured answer yields a value, several yield an array. Only the last step can act. An approval stops the chain. For read directly into email_send body, an Ask read stays private and only the send needs approval. Supply the recipient and title yourself. No bash or nested pipes. To copy text, follow read with write using into="after". ' +
        'Reader steps also work alone. private and email_draft require transform. private returns an opaque reference. Feed it into reference on another private step or email_draft (unsent, owner only). Use inputId from search for prior sources.' +
        (watched
          ? ' watched_edit takes connection and transform for owner approval, or before and after on the current file. Use editConnection for a search match.'
          : ''),
      {
        steps: {
          type: 'array',
          minItems: 1,
          maxItems: pipeLimit,
          items: object(
            {
              name: string(80),
              args: {
                type: 'object',
                description:
                  'Arguments excluding reason and the bound field.' +
                  (editConnections?.length ? ' Watched connections: ' + editConnections.join(', ') : '')
              },
              into: string(80),
              select: string(160)
            },
            ['name', 'args']
          )
        }
      }
    )
  )
  return tools.filter(
    ({ function: fn }) => !Object.hasOwn(readerTools, fn.name) || options['reader.' + fn.name] !== false
  )
}

export function proposerTools({ memory, task, projects, taskMode, ...reader }) {
  const tools = inputTools(reader)
  tools.push(
    tool(
      'query_sql',
      'Call alone with one read-only SQLite SELECT or WITH. Tables: inputs(id,topic,received_at UTC,sender pseudonym,summary approved for reuse), projects(name), tasks(project,title,status open/done,input_id nullable). Earlier retained inputs only. Tasks empty unless tasksAvailable. Use search_inputs with Input #id before reader calls. Evidence only. Up to 100 rows, check truncated.',
      { query: string(4096) }
    )
  )
  if (memory)
    tools.push(
      tool(
        'capture_observation',
        'Propose a new, dated memory note for owner approval. The host chooses its path. For a specific file use write or edit.',
        {
          body: string(4000)
        }
      )
    )
  if (task) {
    const mode = taskMode ?? reader.options?.['projects.create_task']
    tools.push(
      tool(
        'create_task',
        'Create a task naming the next action. Explain why it matters.' +
          (mode === 'allow'
            ? ' May run immediately.'
            : mode === 'off'
              ? ' Disabled.'
              : ' Requires owner approval.'),
        { project: { type: 'string', enum: projects }, title: string(200) }
      )
    )
  }
  tools.push(
    tool(
      'no_action_needed',
      'Finish this review. Use it when no action is warranted, or after taking every warranted action.',
      {}
    )
  )
  return tools
}

// One registry for the model schemas, owner switches and host dispatch checks.
export const inspections = {
  read: { key: 'workspaceRead', field: 'path', description: 'Read a text file by relative path.' },
  ls: {
    key: 'workspaceLs',
    field: 'path',
    description:
      'For a byte count, pass the file path directly to ls instead of running wc -c in Bash. A folder path lists files with byte sizes and subfolders. Use . for the root.'
  },
  find: { key: 'workspaceFind', field: 'query', description: 'Find files and folders by part of a path.' },
  grep: { key: 'workspaceGrep', field: 'query', description: 'Search text files for a literal string.' },
  bash: {
    key: 'workspaceBash',
    field: 'command',
    description: 'Run shell commands on a read-only copy of text files without network access.'
  }
}

export const argumentLimit = 16000

export function editTool(project, changes = '') {
  return tool('edit', 'Replace one unique exact text match.' + changes, {
    project,
    path: string(500),
    after: { type: 'string', maxLength: 65536 },
    before: string(65536)
  })
}

// Proposer still needs approval for these writes even when PA chat has Allow.
function approvalText(mode, actor, draft = false) {
  if (mode === 'off') return ' Disabled.'
  if (draft || mode !== 'allow' || actor === 'proposer') return ' Requires owner approval.'
  if (actor === 'pa') return ' No owner approval required.'
  return ' PA chat can proceed without approval. Proposer requires owner approval.'
}

export function waitTools({ approval, event, chat = true }) {
  const tools = []
  if (approval)
    tools.push(
      tool(
        'wait_for_approval',
        'Call alone to pause until the outstanding approval is decided. No action is queued. Finish instead if no further work depends on it.',
        chat ? { progress: progressSchema() } : {},
        ['reason']
      )
    )
  if (event)
    tools.push(
      tool(
        'wait_for_event',
        'Call alone. Ask to pause this request once until a future UTC time (at, YYYY-MM-DDTHH:mm:ssZ), the next input of the same type and connection as a search match (inputId, optional literal query), or an open task is checked off (project and exact title). Supply exactly one condition. A new message cancels the wait. Never include instructions to execute.',
        {
          at: string(20),
          inputId: { type: 'integer', minimum: 1 },
          query: string(180),
          project: string(200),
          title: string(200),
          progress: progressSchema()
        },
        ['reason']
      )
    )
  return tools
}

// The host builds this list from current scope. A schema never grants authority.
export function actionTools({
  projects,
  options,
  connections,
  extras,
  bash,
  editTarget,
  actor,
  catalogOptions = options
}) {
  const list = []
  list.push(
    tool(
      'reply',
      'Answer the owner in this event conversation.',
      { message: string(4000), ...(actor === 'pa' && { progress: progressSchema() }) },
      ['message', 'reason']
    )
  )
  const display = { title: string(120), message: string(4000) }
  if (options['notify.user'] !== 'off')
    list.push(tool('notify_user', 'Propose a plain-text message for Inbox only.', display))
  if (actor !== 'pa' && options['notify.user'] !== 'off')
    list.push(
      tool(
        'ask_user',
        'Ask one question in Inbox when only the owner can resolve a decision. Put the question in message. Call alone to end this turn. The owner may ignore it or answer in chat.',
        display
      )
    )
  if (options['notify.draw'] !== 'off')
    list.push(
      tool(
        'notify_draw',
        'Replace the Overview tile for this input, schedule, conversation or Dreamer job. Set columns (of 2), rows and a future UTC expiresAt. Optional bars or formatted HTML. Use only div span p h1 h2 h3 strong b em i br ul ol li code with optional inline color or background-color in #RRGGBB.',
        {
          ...display,
          columns: { type: 'integer', enum: [1, 2] },
          rows: { type: 'integer', enum: [1, 2, 3] },
          expiresAt: { ...string(24), description: 'UTC datetime YYYY-MM-DDTHH:mm:ssZ' },
          html: string(8192),
          ...(options.widgetScript !== 'off' && {
            script: {
              ...string(8192),
              description:
                'JavaScript function body returning an HTML string for each view. Arguments html (optional initial markup), tab (label), index (zero-based). No DOM, I/O or async. Example: return "<b>" + tab + "</b>" + html'
            },
            tabs: {
              type: 'array',
              minItems: 2,
              maxItems: 5,
              uniqueItems: true,
              items: string(24),
              description: 'Optional view labels, requires script.'
            }
          }),
          bars: {
            type: 'array',
            minItems: 1,
            maxItems: 10,
            items: object({ label: string(48), value: { type: 'number', minimum: 0 } })
          }
        },
        ['title', 'message', 'columns', 'rows', 'expiresAt', 'reason']
      )
    )
  const project = { type: 'string', enum: projects }
  const title = string(200)
  if (options.workspaceTools) {
    const paths = options.sandbox === false ? ' Paths may be absolute or relative to the project.' : ''
    const changes =
      paths +
      (options.sandbox === false ? '' : ' Use a text extension such as .md for notes.') +
      ' Keep the full JSON arguments within ' +
      argumentLimit +
      ' characters.'
    const readable = { type: 'string', enum: extras.length ? [...projects, '@extra'] : projects }
    for (const [name, { key, field, description }] of Object.entries(inspections)) {
      if (options[key] === 'off' || (name === 'bash' && !bash)) continue
      const host = options.sandbox === false
      const search = host && ['grep', 'find'].includes(name)
      const desc =
        host && name === 'bash'
          ? 'Run Bash directly on the host with the owner account permissions.'
          : description.replace(' by relative path', '') + paths
      list.push(
        tool(
          name,
          desc + (search ? ' Optional path selects the search directory.' : ''),
          {
            project: readable,
            [field]: string(4000),
            ...(search ? { path: string(4000) } : {})
          },
          ['project', field, 'reason']
        )
      )
    }
    const fields = { project, path: string(500), after: { type: 'string', maxLength: 65536 } }
    if (options['workspace.edit'] !== 'off') {
      const edit = editTool(project, changes)
      if (editTarget) {
        const schema = edit.function.parameters
        schema.properties.hmac = {
          type: 'string',
          enum: [editTarget.hmac],
          description: 'Use this HMAC instead of path to edit the current watched file.'
        }
        schema.required = schema.required.filter((key) => key !== 'path')
        edit.function.description += ' Supply exactly one of path or hmac.'
      }
      list.push(edit)
    }
    if (options['workspace.rm'] !== 'off')
      list.push(
        tool('rm', 'Move one existing text file to trash. No folders or protected files.' + paths, {
          project,
          path: fields.path
        })
      )
    if (options['workspace.write'] !== 'off')
      list.push(
        tool(
          'write',
          'Propose creating or replacing a text document in an existing folder.' + changes,
          fields
        )
      )
  }
  if (options['projects.add_task'] !== 'off')
    list.push(
      tool(
        'add_task',
        'Add a specific task.' + approvalText(catalogOptions['projects.add_task'], actor, true),
        {
          project,
          title
        }
      )
    )
  if (options['memory.add'] !== 'off' && projects.includes('@memory'))
    list.push(
      tool(
        'add_memory',
        'Append one fact to MEMORY.md.' + approvalText(catalogOptions['memory.add'], actor),
        { title: string(1000) }
      )
    )
  if (options['projects.add_note'] !== 'off')
    list.push(
      tool('add_note', 'Append a project note.' + approvalText(catalogOptions['projects.add_note'], actor), {
        project,
        title
      })
    )
  if (options['projects.complete_task'] !== 'off')
    list.push(
      tool(
        'complete_task',
        'Complete an exact open task.' + approvalText(catalogOptions['projects.complete_task'], actor),
        { project, title }
      )
    )
  if (options['schedules.create'] !== 'off')
    list.push(
      tool(
        'schedule',
        'For future edits of one watched file use repeat=file with its numeric inputId (fileInputId for this file or a file match returned by search_inputs), target and title only. Otherwise schedule instructions at required HH:MM. Only when the instructions must run at a future time or repeat; do or record the work now otherwise. Use YYYY-MM-DD for date (start, required for once/monthly/yearly) and optional inclusive endDate. Weekly requires days (Sunday 0). Use an IANA timeZone.' +
          approvalText(catalogOptions['schedules.create'], actor),
        {
          target: project,
          title: string(4000),
          time: string(5),
          repeat: { type: 'string', enum: ['once', 'daily', 'weekly', 'monthly', 'yearly', 'file'] },
          inputId: { type: 'integer', minimum: 1 },
          date: string(10),
          endDate: string(10),
          timeZone: string(100),
          newChat: { type: 'boolean' },
          days: { type: 'array', items: { type: 'integer', minimum: 0, maximum: 6 } }
        },
        ['target', 'title', 'repeat', 'reason']
      )
    )
  return list.concat(connectionTools(connections ?? []))
}

// An omitted connection list is for the settings reference only.
export function connectionTools(connections) {
  const title = string(200)
  const list = []
  const outputs = {
    'email.send': {
      description:
        'Send an email to a known address. Allow can send immediately. For a draft only, prepare text without calling this tool.',
      fields: { to: string(320), title, body: string(65536) }
    },
    ...pluginTools,
    'files.create': {
      description:
        'Create a genuinely new document at the watched folder root. Never use to update an existing file.',
      fields: { name: string(200), body: string(65536) }
    },
    'folders.create': {
      description: 'Create a folder in the selected watched folder.',
      fields: { name: string(200) }
    }
  }
  for (const [name, { description, fields }] of Object.entries(outputs)) {
    const ids = connections?.filter((c) => c.tool === name).map((c) => c.connection)
    if (!ids || ids.length)
      list.push(
        tool(name.replace('.', '_'), description, {
          connection: { type: 'string', ...(ids && { enum: ids }) },
          ...fields
        })
      )
  }
  return list
}
