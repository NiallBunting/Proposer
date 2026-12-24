// Batched tool-call regression tests: independent calls combine, at most one
// approval-requiring operation is submitted per response, dependent references
// are rejected, and every model response spends one turn of the budget.
import { test } from 'node:test'
import assert from 'node:assert/strict'
import { existsSync, mkdtempSync, mkdirSync, rmSync } from 'node:fs'
import { join } from 'node:path'
import { tmpdir } from 'node:os'
import { Desktop } from '../src/desktop.js'
import { Live } from '../src/live.js'

const codec = {
  isEncryptionAvailable: () => true,
  encryptString: (s) => Buffer.from(s),
  decryptString: (b) => b.toString()
}

// Captures every outbound model call so tests can assert what was executed and
// what the next turn saw. proposerTurn receives the fields the transport
// serialises into the request.
const setup = (t, adapters = {}, provider = 'reader') => {
  const base = mkdtempSync(join(tmpdir(), 'batch-test-')),
    home = join(base, 'data')
  mkdirSync(home)
  const desk = new Desktop(join(home, 'workspace'))
  desk.dispatch('settings', { key: 'watcherDelay', value: 0, base: desk.snapshot().config })
  const seen = { reader: [], jev: [], proposer: [], deliver: [] }
  const api = {
    complete: async (c, k, system, prompt) => {
      seen.reader.push({ c, system, prompt })
      return adapters.complete?.(c, k, system, prompt)
    },
    jevBatch: async (c, k, state, specs) => {
      seen.jev.push({ c, state, specs })
      return adapters.jevBatch?.(c, k, state, specs)
    },
    proposerTurn: async (c, k, system, state, tools) => {
      seen.proposer.push({ c, system, state, tools: tools?.map((x) => x.function.name) })
      return adapters.proposerTurn?.(c, k, system, state, tools)
    },
    deliver: async (c, secret, root, call, uid) => {
      seen.deliver.push({ c, call, uid })
      return adapters.deliver?.(c, secret, root, call, uid)
    }
  }
  const live = new Live(desk.app, home, codec, api)
  t.after(() => {
    live.stop()
    desk.app.bus.db.close()
    rmSync(base, { recursive: true })
  })
  const add = (value, password) =>
    live.configure({
      base: live.snapshot().connectionBase,
      value: {
        name: 'Test',
        description: 'Accounts payable',
        project: '',
        enabled: true,
        interval: 60,
        ...value
      },
      password
    })
  add({ type: 'model', url: 'https://brain.test/v1', model: 'brain' })
  add({ type: 'model', url: 'https://reader.test/v1', model: 'reader', provider })
  const watch = { type: 'watcher', path: join(base, 'watch') }
  const mail = { type: 'mail', host: 'example.test', port: 993, smtpPort: 465, user: 'me', mailbox: 'INBOX' }
  const receive = (id, body) => {
    const eventId = desk.app.receive({ id, from: 'private@example.test', body })
    desk.app.drain()
    return eventId
  }
  const set = (key, value) => desk.dispatch('settings', { key, value, base: desk.snapshot().config })
  const stateOf = (id) => live.b.one('SELECT state FROM events WHERE id=?', id).state
  return { base, home, desk, live, api, add, watch, mail, seen, receive, set, stateOf }
}

const safe = (prompt = 'How many?', min = 0, max = 10) => ({
  name: 'safetype',
  args: { reason: 'Count it.', questions: [{ type: 'integer', prompt, min, max }] }
})
const search = (query = 'paris') => ({ name: 'search_inputs', args: { query, reason: 'Find it.' } })
const task = (title, reason = 'Needed.') => ({
  name: 'create_task',
  args: { project: '@memory', title, reason }
})
const note = (body) => ({ name: 'capture_observation', args: { body, reason: 'Keep it.' } })
const finish = () => ({ name: 'no_action_needed', args: { reason: 'Nothing actionable.' } })
const guidanceOf = (state) => state.readerValidationError

// ------------------------------------------------- non-blocking combinations

test('a batch combines a search and a reader question without extra rounds', async (t) => {
  const turns = []
  const s = setup(t, {
    complete: async (c, k, system, prompt) => {
      if (system.includes('dictionary word')) return 'invoice'
      return '[4]'
    },
    proposerTurn: async (c, k, system, state) => {
      turns.push(state)
      return turns.length === 1 ? [search(), safe()] : finish()
    }
  })
  const id = s.receive('ev1', 'Flight to paris confirmed.')
  await s.live.evaluate()
  // Both calls ran; one reader round was consumed and the results are attributed.
  assert.equal(turns.length, 2)
  // The host exposes turn and limit accounting on every turn.
  assert.equal(turns[0].turnBudget, 32)
  assert.equal(turns[0].turnsUsed, 0)
  assert.equal(turns[0].turnsRemaining, 32)
  for (const key of ['inspectionsLeft', 'searchesLeft', 'proposalLimit']) assert.ok(!(key in turns[0]))
  assert.equal(turns[1].turnsUsed, 1)
  assert.equal(turns[1].inputSearch.length, 1)
  assert.deepEqual(
    turns[1].history.map((batch) => batch.map((x) => x.answer)),
    [[4]]
  )
  assert.equal(s.seen.reader.filter(({ c }) => c.provider === 'reader').length, 2)
  assert.equal(s.stateOf(id), 'no_action_needed')
})

test('two batches can gather four reader answers in two turns', async (t) => {
  const turns = []
  const s = setup(t, {
    complete: async (c, k, system) => (system.includes('dictionary word') ? 'invoice' : '[4]'),
    proposerTurn: async (c, k, system, state) => {
      turns.push(state)
      if (turns.length === 1) return [safe('First?'), safe('Second?')]
      return turns.length === 2 ? [safe('Third?'), safe('Fourth?')] : finish()
    }
  })
  s.set('toolBudget', 3)
  const id = s.receive('ev1', 'Flight to paris confirmed.')
  await s.live.evaluate()
  assert.equal(turns.length, 3)
  assert.equal(turns[2].turnsRemaining, 1)
  assert.deepEqual(
    turns[2].history.flat().map((item) => item.answer),
    [4, 4, 4, 4]
  )
  assert.equal(s.stateOf(id), 'no_action_needed')
})

test('systemone and safetype batch together on a Jev reader', async (t) => {
  const turns = []
  const s = setup(
    t,
    {
      complete: async (c, k, system) => (system.includes('dictionary word') ? 'invoice' : '[4]'),
      jevBatch: async (c, k, state) => ({ q0: { choice: 'USD' } }),
      proposerTurn: async (c, k, system, state) => {
        turns.push(state)
        return turns.length === 1
          ? [
              {
                name: 'systemone',
                args: {
                  reason: 'Currency?',
                  state: 'Accounts context',
                  questions: [{ type: 'choice', prompt: 'Currency?', options: ['USD', 'GBP'] }]
                }
              },
              safe('How many?')
            ]
          : finish()
      }
    },
    'reader-jev'
  )
  const id = s.receive('ev1', 'Invoice due.')
  await s.live.evaluate()
  assert.equal(s.seen.jev.length, 1)
  assert.deepEqual(
    turns[1].history.map((batch) => batch.map((x) => x.answer)),
    [['USD'], [4]]
  )
  assert.equal(s.stateOf(id), 'no_action_needed')
})

test('allowed inspections batch and attribute their results', async (t) => {
  const turns = []
  const s = setup(t, {
    complete: async (c, k, system) => (system.includes('dictionary word') ? 'invoice' : '[]'),
    proposerTurn: async (c, k, system, state) => {
      turns.push(state)
      if (turns.length === 1)
        return [
          { name: 'read', args: { project: '@memory', path: 'USER.md', reason: 'Check' } },
          { name: 'ls', args: { project: '@memory', path: '.', reason: 'Check' } }
        ]
      return finish()
    }
  })
  s.set('workspaceRead', 'allow')
  s.set('workspaceLs', 'allow')
  const id = s.receive('ev1', 'Flight confirmed.')
  await s.live.evaluate()
  assert.equal(turns.length, 2)
  assert.deepEqual(
    turns[1].workspaceResults.map((r) => r.name),
    ['read', 'ls']
  )
  assert.equal(s.stateOf(id), 'no_action_needed')
})

// -------------------------------------------------- mixed approval policies

test('an allowed output executes beside one approval-requiring proposal', async (t) => {
  let connId
  const turns = []
  const s = setup(t, {
    deliver: async () => {},
    proposerTurn: async (c, k, system, state) => {
      turns.push(state)
      if (state.takenActions?.length) return finish()
      return [
        {
          name: 'files_create',
          args: { connection: connId, name: 'report.md', body: 'text', reason: 'Save it.' }
        },
        task('Collect order 42')
      ]
    }
  })
  mkdirSync(s.watch.path)
  connId = s.add({ ...s.watch, 'files.create': 'allow' })
  const id = s.receive('ev1', 'Flight confirmed.')
  await s.live.evaluate()
  // The Allow output delivered without a decision; the Ask task waits.
  assert.equal(s.seen.deliver.length, 1)
  const [op] = s.desk.app.pending()
  assert.equal(op.call.tool, 'projects.create_task')
  assert.deepEqual(
    turns[1].takenActions.map((a) => a.outcome),
    ['Delivered', 'Requested owner approval']
  )
  assert.equal(s.live.b.trace(id).event.state, 'done')
})

test('an Ask inspection pauses after the non-blocking calls ran', async (t) => {
  const turns = []
  const s = setup(t, {
    complete: async (c, k, system) => (system.includes('dictionary word') ? 'invoice' : '[4]'),
    proposerTurn: async (c, k, system, state) => {
      turns.push(state)
      if (state.workspaceResults?.length) return finish()
      return [
        safe('How many?'),
        { name: 'read', args: { project: '@memory', path: 'USER.md', reason: 'Check' } }
      ]
    }
  })
  // The inspection is the batch's single approval-requiring call.
  s.set('workspaceRead', 'ask')
  const id = s.receive('ev1', 'Flight confirmed.')
  await s.live.evaluate()
  const [op] = s.desk.app.pending()
  assert.equal(op.actor, 'inspection')
  assert.equal(turns.length, 1)
  // The reader round completed before the pause and survives the resume.
  await s.live.decision(op.token, true)
  await s.live.evaluate()
  assert.equal(turns.length, 2)
  assert.deepEqual(
    turns[1].workspaceResults.map((r) => r.name),
    ['read']
  )
  assert.deepEqual(
    turns[1].history.map((batch) => batch.map((x) => x.answer)),
    [[4]]
  )
  assert.equal(s.stateOf(id), 'no_action_needed')
})

test('an approval pending rejects further approval-requiring batches', async (t) => {
  const turns = []
  const s = setup(t, {
    complete: async (c, k, system) => (system.includes('dictionary word') ? 'invoice' : '[4]'),
    proposerTurn: async (c, k, system, state) => {
      turns.push(state)
      if (turns.length === 1) return task('Collect order 42')
      if (turns.length === 2) return [task('Email the supplier', 'Second.'), safe('How many?')]
      if (turns.length === 3) return safe('How many?')
      return finish()
    }
  })
  const id = s.receive('ev1', 'Flight confirmed.')
  await s.live.evaluate()
  // Turn two stacked a second approval on the pending one: rejected whole.
  assert.match(guidanceOf(turns[2]), /approval is already pending/)
  assert.equal(s.desk.app.pending().length, 1)
  // The non-blocking retry ran and the review finished.
  assert.deepEqual(
    turns[3].history.map((batch) => batch.map((x) => x.answer)),
    [[4]]
  )
  assert.equal(s.stateOf(id), 'done')
})

test('dependent references to unreturned input IDs are rejected', async (t) => {
  const turns = []
  const s = setup(t, {
    complete: async (c, k, system) => (system.includes('dictionary word') ? 'invoice' : '[4]'),
    proposerTurn: async (c, k, system, state) => {
      turns.push(state)
      if (turns.length === 1)
        return [search(), { name: 'ask', args: { question: 'Details?', inputId: 12345 } }]
      if (turns.length === 2) return search()
      return finish()
    }
  })
  const id = s.receive('ev1', 'Flight to paris confirmed.')
  await s.live.evaluate()
  assert.match(guidanceOf(turns[1]), /earlier search_inputs result.*Omit inputId/)
  // The dependent call belongs in a later turn: the search ran alone.
  assert.equal(turns[2].inputSearch.length, 1)
  assert.equal(s.stateOf(id), 'no_action_needed')
})

for (const name of ['ask', 'disclosure']) {
  test(name + ' can request approval directly on the first reader round', async (t) => {
    const turns = []
    const list = 'Milk\nEggs\nTea\nBread\nRice\nBeans\nApples'
    const question = 'Please list the current contents of the list exactly as written (all 7 lines).'
    const s = setup(t, {
      complete: async (c, k, system) => (system.includes('dictionary word') ? 'invoice' : list),
      proposerTurn: async (c, k, system, state, tools) => {
        turns.push({ state, names: tools.map((tool) => tool.function.name) })
        if (turns.length === 1) return task('Review', '')
        if (turns.length > 2) return finish()
        return { name, args: name === 'ask' ? { question } : { reason: 'Review the complete message.' } }
      }
    })
    const id = s.receive('ev1', 'Private introduction\n' + list)
    await s.live.evaluate()
    assert.match(guidanceOf(turns[1].state), /^create_task: Supply reason/)
    for (const tool of ['ask', 'disclosure']) assert.ok(turns[1].names.includes(tool))
    assert.equal(s.stateOf(id), 'disclosure')
    const [request] = s.desk.dispatch('trace', { id }).disclosures
    assert.equal(request.round, 1)
    if (name === 'ask') assert.equal(request.excerpt, list)
    else assert.match(request.excerpt, /Private introduction/)
    assert.doesNotMatch(JSON.stringify(turns), /Private introduction|Apples/)
  })
}

// ---------------------------------------------------------- invalid batches

test('terminal calls are never combined with other calls', async (t) => {
  const turns = []
  const s = setup(t, {
    complete: async (c, k, system) => (system.includes('dictionary word') ? 'invoice' : '[]'),
    proposerTurn: async (c, k, system, state) => {
      turns.push(state)
      return turns.length === 1 ? [finish(), task('Collect order 42')] : finish()
    }
  })
  const id = s.receive('ev1', 'Flight confirmed.')
  await s.live.evaluate()
  assert.match(guidanceOf(turns[1]), /end the response by themselves/)
  assert.equal(s.stateOf(id), 'no_action_needed')
})

test('identical, unknown and reason-less calls are rejected before dispatch', async (t) => {
  for (const [batch, guidance] of [
    [[safe('How many?'), safe('How many?')], /identical call/],
    [[{ name: 'bogus', args: { reason: 'x' } }, safe()], /currently offered function/],
    [
      [
        {
          name: 'safetype',
          args: { questions: [{ type: 'integer', prompt: 'How many?', min: 0, max: 10 }] }
        },
        safe()
      ],
      // Reader calls reach the detailed validation instead of the generic
      // pre-check message.
      /Add a short 'reason'/
    ]
  ]) {
    const turns = []
    const s = setup(t, {
      complete: async (c, k, system) => (system.includes('dictionary word') ? 'invoice' : '[4]'),
      proposerTurn: async (c, k, system, state) => (turns.push(state), turns.length === 1 ? batch : finish())
    })
    const id = s.receive('ev1', 'Flight confirmed.')
    await s.live.evaluate()
    assert.match(guidanceOf(turns[1]), guidance)
    assert.equal(s.stateOf(id), 'no_action_needed')
  }
})

test('three permitted actions and a reader call share one turn', async (t) => {
  const turns = []
  const s = setup(t, {
    complete: async (c, k, system) => (system.includes('dictionary word') ? 'invoice' : '[4]'),
    proposerTurn: async (c, k, system, state) => {
      turns.push(state)
      if (turns.length === 1)
        return [
          task('Collect order 42'),
          task('Email the supplier'),
          task('Book the courier'),
          safe('How many?')
        ]
      return finish()
    }
  })
  s.set('projects.create_task', 'allow')
  const id = s.receive('ev1', 'Flight confirmed.')
  await s.live.evaluate()
  assert.equal(s.live.app.files.tasks().length, 3)
  assert.equal(turns[1].turnsUsed, 1)
  assert.equal(s.stateOf(id), 'done')
})

test('malformed external output arguments fail the batch before any consequential call', async (t) => {
  let n = 0
  for (const [bad, guidance] of [
    [
      { name: 'report.md', reason: 'Save it.' },
      /files_create: Invalid output parameters; files\.create expects body, name\./
    ],
    [
      { name: 'nested/report.md', body: 'text', reason: 'Save it.' },
      /^files_create: Choose a new plain name\./
    ]
  ]) {
    const turns = []
    let connId
    const s = setup(t, {
      deliver: async () => {},
      proposerTurn: async (c, k, system, state) => {
        turns.push(state)
        if (turns.length === 1)
          return [
            { name: 'read', args: { project: '@memory', path: 'USER.md', reason: 'Check' } },
            { name: 'files_create', args: { connection: connId, ...bad } }
          ]
        return finish()
      }
    })
    s.set('workspaceRead', 'allow')
    connId = s.add({ ...s.watch, 'files.create': 'allow' })
    const id = s.receive('bad-' + ++n, 'Flight confirmed.')
    await s.live.evaluate()
    // The malformed output rejected the whole batch before the inspection ran,
    // with host guidance naming the tool and the expected parameters.
    assert.match(guidanceOf(turns[1]), guidance)
    assert.equal(turns[1].workspaceResults.length, 0)
    assert.equal(s.seen.deliver.length, 0)
    assert.equal(s.stateOf(id), 'no_action_needed')
  }
})

// ------------------------------------------------- reader validation feedback

test('reader questions missing required fields get specific guidance', async (t) => {
  const turns = []
  const s = setup(t, {
    complete: async (c, k, system) => (system.includes('dictionary word') ? 'invoice' : '[4]'),
    proposerTurn: async (c, k, system, state) => {
      turns.push(state)
      if (turns.length === 1)
        return {
          name: 'safetype',
          args: {
            reason: 'Extract.',
            questions: [
              { type: 'integer', min: 0, max: 10 },
              { type: 'date', prompt: 'Deadline?', min: 0 }
            ]
          }
        }
      return finish()
    }
  })
  const id = s.receive('ev1', 'Flight confirmed.')
  await s.live.evaluate()
  // Every problem is reported together: which question, why, and the fix.
  const guidance = guidanceOf(turns[1])
  assert.match(
    guidance,
    /^safetype: Question 1 is missing the required 'prompt' property\. Every question needs type, prompt and its own fields\./
  )
  assert.match(
    guidance,
    /Question 2 has unexpected properties; date and datetime questions accept only type and prompt\./
  )
  assert.equal(s.stateOf(id), 'no_action_needed')
})

test('corrections repeat within one run and guidance never echoes the call', async (t) => {
  const canary = 'zzcan' + Date.now().toString(36)
  const turns = []
  const s = setup(t, {
    complete: async (c, k, system) => (system.includes('dictionary word') ? 'invoice' : '[4]'),
    proposerTurn: async (c, k, system, state) => {
      turns.push(structuredClone(state))
      if (turns.length <= 2)
        return {
          name: 'safetype',
          args: {
            reason: 'Extract.',
            questions: [
              {
                type: 'integer',
                prompt: 'How many ' + canary + '?',
                ...(turns.length === 1 ? { min: 'zero', max: 10 } : {})
              }
            ]
          }
        }
      if (turns.length === 3)
        return {
          name: 'safetype',
          args: { reason: 'Extract.', questions: [{ type: 'integer', prompt: 'How many?', min: 0, max: 10 }] }
        }
      return finish()
    }
  })
  const id = s.receive('ev1', 'Flight confirmed.')
  await s.live.evaluate()
  // Two corrections were accepted before the valid call ran.
  assert.equal(turns.length, 4)
  assert.match(guidanceOf(turns[1]), /missing usable 'min' and 'max' bounds/)
  assert.match(guidanceOf(turns[2]), /missing usable 'min' and 'max' bounds/)
  assert.ok(!guidanceOf(turns[1]).includes(canary))
  assert.ok(!guidanceOf(turns[2]).includes(canary))
  assert.ok(!JSON.stringify(s.live.b.trace(id)).includes(canary))
  assert.deepEqual(
    turns[3].history.map((batch) => batch.map((x) => x.answer)),
    [[4]]
  )
  assert.equal(s.stateOf(id), 'no_action_needed')
})

test('long multiline prompts and Jev context are accepted', async (t) => {
  const seenJev = []
  const s = setup(
    t,
    {
      complete: async (c, k, system) => (system.includes('dictionary word') ? 'invoice' : '[]'),
      jevBatch: async (c, k, state, specs) => {
        seenJev.push({ state, specs })
        return { q0: { choice: 'Refund request' } }
      },
      proposerTurn: async (c, k, system, state) => {
        return seenJev.length
          ? finish()
          : {
              name: 'systemone',
              args: {
                reason: 'Classify.',
                state: 'line one\n' + 'x'.repeat(4900) + '\nline three',
                questions: [
                  {
                    type: 'choice',
                    prompt: 'What is this email about?\n' + 'Details follow.\n'.repeat(170),
                    // Redundant Unknown is removed automatically before checking.
                    options: ['Unknown', 'Refund request', 'Delivery notice']
                  }
                ]
              }
            }
      }
    },
    'reader-jev'
  )
  const id = s.receive('ev1', 'Flight confirmed.')
  await s.live.evaluate()
  const [{ state, specs }] = seenJev
  assert.ok(state.context.length > 4900 && state.context.includes('\n'))
  assert.deepEqual(Object.keys(specs.q0.criteria), ['Refund request', 'Delivery notice', 'Unknown', 'Other'])
  assert.equal(s.stateOf(id), 'no_action_needed')
})

test('over-length prompts and control characters are rejected', async (t) => {
  const cases = [
    [
      'reader',
      {
        name: 'safetype',
        args: { reason: 'Extract.', questions: [{ type: 'date', prompt: 'a'.repeat(3001) }] }
      },
      /up to 3000 characters/
    ],
    [
      'reader',
      {
        name: 'safetype',
        args: { reason: 'Extract.', questions: [{ type: 'date', prompt: 'Deadline?\rOver?' }] }
      },
      /ordinary whitespace/
    ],
    [
      'reader',
      {
        name: 'safetype',
        args: { reason: 'Extract.', questions: [{ type: 'date', prompt: 'Deadline?\u0000?' }] }
      },
      /ordinary whitespace/
    ],
    [
      'reader-jev',
      {
        name: 'systemone',
        args: {
          reason: 'Classify.',
          state: 'x'.repeat(5001),
          questions: [{ type: 'noul', prompt: 'Urgent?' }]
        }
      },
      /up to 5000 characters/
    ]
  ]
  for (const [provider, call, guidance] of cases) {
    const turns = []
    const s = setup(
      t,
      {
        complete: async (c, k, system) => (system.includes('dictionary word') ? 'invoice' : '[]'),
        jevBatch: async () => ({ q0: { noul: 0.5 } }),
        proposerTurn: async (c, k, system, state) => {
          turns.push(state)
          return turns.length === 1 ? call : finish()
        }
      },
      provider
    )
    const id = s.receive('ev1', 'Flight confirmed.')
    await s.live.evaluate()
    assert.match(guidanceOf(turns[1]), guidance)
    assert.equal(s.stateOf(id), 'no_action_needed')
  }
})

test('an invalid preflight reader call consumes no reader round', async (t) => {
  const turns = []
  const s = setup(t, {
    complete: async (c, k, system) => (system.includes('dictionary word') ? 'invoice' : '[4]'),
    proposerTurn: async (c, k, system, state) => {
      turns.push(structuredClone(state))
      if (turns.length === 1)
        return {
          name: 'safetype',
          args: { reason: 'Extract.', questions: [{ type: 'integer', prompt: 'How many?' }] }
        }
      if (turns.length === 2) return safe('How many?')
      return finish()
    }
  })
  const id = s.receive('ev1', 'Flight confirmed.')
  await s.live.evaluate()
  // The rejected call was never dispatched: no round was reserved.
  assert.deepEqual(turns[1].history, [])
  // The corrected call consumed the single round it used.
  assert.deepEqual(
    turns[2].history.map((batch) => batch.map((x) => x.answer)),
    [[4]]
  )
  assert.equal(s.seen.reader.filter(({ c }) => c.provider === 'reader').length, 2)
  assert.equal(s.stateOf(id), 'no_action_needed')
})

test('a corrected response can batch independent calls', async (t) => {
  const turns = []
  const s = setup(t, {
    complete: async (c, k, system) => (system.includes('dictionary word') ? 'invoice' : '[4]'),
    proposerTurn: async (c, k, system, state) => {
      turns.push(structuredClone(state))
      if (turns.length === 1)
        return [
          safe('How many?'),
          {
            name: 'safetype',
            args: { reason: 'Bad.', questions: [{ type: 'integer', prompt: 'How many?' }] }
          }
        ]
      if (turns.length === 2) return [search('paris'), safe('How many?')]
      return finish()
    }
  })
  const id = s.receive('ev1', 'Flight to paris confirmed.')
  await s.live.evaluate()
  // The invalid call rejected the whole batch before any call ran.
  assert.match(guidanceOf(turns[1]), /^safetype: Question 1 is missing usable 'min' and 'max' bounds/)
  assert.deepEqual(turns[1].history, [])
  assert.equal(turns[1].inputSearch.length, 0)
  // The correction batched the search with the fixed reader call.
  assert.equal(turns[2].inputSearch.length, 1)
  assert.deepEqual(
    turns[2].history.map((batch) => batch.map((x) => x.answer)),
    [[4]]
  )
  assert.equal(s.stateOf(id), 'no_action_needed')
})

test('connector-rejected responses spend model turns until the budget stops', async (t) => {
  let rejected = 0
  const s = setup(t, {
    complete: async (c, k, system) => (system.includes('dictionary word') ? 'invoice' : '[]'),
    proposerTurn: async () => {
      rejected++
      throw Object.assign(Error('Expected one offered proposer tool'), {
        reviewCalls: [{ name: 'bogus', args: '{}' }]
      })
    }
  })
  s.set('toolBudget', 2)
  const id = s.receive('ev1', 'Flight confirmed.')
  await s.live.evaluate()
  // Each malformed response spent a turn; the budget stopped the review.
  assert.equal(rejected, 2)
  const steps = s.live.b.trace(id).steps
  assert.equal(
    steps.filter((step) => /Use offered functions with valid arguments\./.test(step.outcome ?? '')).length,
    2
  )
  assert.ok(steps.some((step) => /turn budget of 2 reached/.test(step.outcome ?? '')))
  assert.equal(s.stateOf(id), 'done')
})

// ------------------------------------------------------------ turn budgets

test('every response spends one turn of the budget', async (t) => {
  const turns = []
  const s = setup(t, {
    complete: async (c, k, system) => (system.includes('dictionary word') ? 'invoice' : '[4]'),
    proposerTurn: async (c, k, system, state) => {
      turns.push(structuredClone(state))
      if (turns.length === 1) return [safe('First?'), safe('Second?')]
      if (turns.length === 2) return safe('Third?')
      return finish()
    }
  })
  s.set('toolBudget', 2)
  const id = s.receive('ev1', 'Flight confirmed.')
  await s.live.evaluate()
  // The two-call batch spent one turn; the single call spent the second. The next response stops.
  assert.equal(turns.length, 2)
  assert.equal(turns[0].turnsUsed, 0)
  assert.equal(turns[0].turnsRemaining, 2)
  assert.equal(turns[1].turnsUsed, 1)
  assert.equal(turns[1].turnsRemaining, 1)
  assert.equal(turns[1].history.length, 2)
  const steps = s.live.b.trace(id).steps
  assert.ok(steps.some((step) => /Stopped: turn budget of 2 reached/.test(step.outcome ?? '')))
  assert.equal(s.stateOf(id), 'done')
})

test('a rejected response still spends its turn', async (t) => {
  const turns = []
  const s = setup(t, {
    complete: async (c, k, system) => (system.includes('dictionary word') ? 'invoice' : '[]'),
    proposerTurn: async (c, k, system, state) => {
      turns.push(state)
      return [task('Collect order 42'), task('Email the supplier')]
    }
  })
  s.set('toolBudget', 2)
  const id = s.receive('ev1', 'Flight confirmed.')
  await s.live.evaluate()
  // The rejected response spent turn one; the correction spent turn two, then
  // the model-turn budget stopped the review instead of failing it.
  assert.equal(turns.length, 2)
  assert.equal(turns[1].turnsUsed, 1)
  const steps = s.live.b.trace(id).steps
  assert.ok(steps.some((step) => /At most one approval-requiring operation/.test(step.outcome ?? '')))
  assert.ok(steps.some((step) => /turn budget of 2 reached/.test(step.outcome ?? '')))
  assert.equal(s.stateOf(id), 'done')
})

test('inspections and searches have no separate quotas', async (t) => {
  const turns = []
  const s = setup(t, {
    complete: async (c, k, system) => (system.includes('dictionary word') ? 'invoice' : '[]'),
    proposerTurn: async (c, k, system, state) => {
      turns.push(state)
      if (turns.length === 1)
        return [
          ...Array.from({ length: 9 }, (_, i) => ({
            name: 'read',
            args: { project: '@memory', path: 'USER.md', reason: 'Check ' + i }
          })),
          ...Array.from({ length: 5 }, (_, i) => ({
            name: 'search_inputs',
            args: { query: 'flight ' + i, reason: 'Check' }
          }))
        ]
      if (turns.length === 2)
        return { name: 'read', args: { project: '@memory', path: 'USER.md', reason: 'Check' } }
      return finish()
    }
  })
  s.set('workspaceRead', 'allow')
  const id = s.receive('ev1', 'Flight confirmed.')
  await s.live.evaluate()
  assert.equal(turns[2].workspaceResults.length, 10)
  assert.equal(turns[2].inputSearch.length, 5)
  assert.equal(s.stateOf(id), 'no_action_needed')
})

// ------------------------------------------------------- chat and workers

test('PA chat batches independent calls but refuses two simultaneous approvals', async (t) => {
  const turns = []
  const s = setup(t, {
    complete: async (c, k, system) => (system.includes('dictionary word') ? 'invoice' : '[]'),
    proposerTurn: async (c, k, system, state) => {
      turns.push(state)
      if (state.worker === 'chat.received')
        return state.workspaceResults?.length
          ? [task('Collect order 42'), task('Email the supplier')]
          : [
              { name: 'search_inputs', args: { query: 'paris', reason: 'Find it.' } },
              { name: 'read', args: { project: '@memory', path: 'USER.md', reason: 'Check' } }
            ]
      return finish()
    }
  })
  s.set('workspaceRead', 'allow')
  s.set('toolBudget', 3)
  s.receive('ev1', 'Flight to paris confirmed.')
  await s.live.evaluate()
  await s.live.chat('Check the workspace')
  const chatTurns = turns.filter((state) => state.worker === 'chat.received')
  assert.equal(chatTurns.length, 3)
  assert.equal(chatTurns[1].workspaceResults.length, 1)
  assert.equal(chatTurns[1].inputSearch.length, 1)
  assert.match(guidanceOf(chatTurns[2]), /one approval-requiring/)
})

test('scheduled workers batch information calls without readers', async (t) => {
  const turns = []
  const s = setup(t, {
    complete: async (c, k, system) => (system.includes('dictionary word') ? 'invoice' : '[]'),
    proposerTurn: async (c, k, system, state) => {
      turns.push(state)
      if (state.workspaceResults?.length)
        return { name: 'reply', args: { message: 'Done.', reason: 'Finished.' } }
      return [
        { name: 'read', args: { project: '@memory', path: 'USER.md', reason: 'Check' } },
        { name: 'ls', args: { project: '@memory', path: '.', reason: 'Check' } }
      ]
    }
  })
  s.set('workspaceRead', 'allow')
  s.set('workspaceLs', 'allow')
  s.desk.dispatch('job', {
    title: 'Check',
    time: '09:00',
    date: '2027-01-01',
    repeat: 'once',
    timeZone: 'UTC',
    enabled: true,
    target: '@memory',
    base: s.desk.snapshot().jobBase
  })
  s.desk.schedule(new Date('2027-01-01T09:00:00Z'))
  await s.live.evaluate()
  const workerTurns = turns.filter((state) => state.worker === 'task.due')
  assert.equal(workerTurns.length, 2)
  assert.deepEqual(
    workerTurns.at(-1).workspaceResults.map((r) => r.name),
    ['read', 'ls']
  )
  // Workers never receive reader tools.
  const offered = s.seen.proposer.at(-1).tools
  for (const name of ['ask', 'safetype', 'systemone', 'disclosure']) assert.ok(!offered.includes(name), name)
})

// ------------------------------------------- independent calls and one approval

test('a batch combines a search with a reader question about a previously returned inputId', async (t) => {
  const turns = []
  let call = 0
  const s = setup(t, {
    complete: async (c, k, system) => (system.includes('dictionary word') ? 'invoice' : '[4]'),
    proposerTurn: async (c, k, system, state) => {
      turns.push(state)
      call++
      if (call === 1) return finish()
      if (!state.inputSearch.length) return search()
      if (call === 3)
        return [
          search('hotel'),
          {
            name: 'safetype',
            args: {
              reason: 'Check the match.',
              inputId: target,
              questions: [{ type: 'integer', prompt: 'How many?', min: 0, max: 10 }]
            }
          }
        ]
      return finish()
    }
  })
  // ev0 is the older input the search can match; ev1 is under review.
  const target = s.receive('ev0', 'Flight to paris confirmed.')
  const id = s.receive('ev1', 'Invoice received.')
  await s.live.evaluate()
  // The inputId came from an earlier response, so it is valid beside a new search.
  assert.equal(turns.length, 4)
  assert.ok(!turns[2].readerValidationError)
  assert.equal(turns[2].inputSearch.length, 2)
  assert.deepEqual(
    turns[2].history.map((batch) => batch.map((x) => x.answer)),
    [[4]]
  )
  // The reader answered about the matched input, not the current one.
  assert.ok(s.seen.reader.some(({ prompt }) => prompt.includes('Flight to paris')))
  assert.equal(s.stateOf(id), 'no_action_needed')
})

test('PA proposals carry the effective approval policy into batch validation', async (t) => {
  const turns = []
  const s = setup(t, {
    complete: async (c, k, system) => (system.includes('dictionary word') ? 'invoice' : '[]'),
    proposerTurn: async (c, k, system, state) => {
      turns.push(state)
      if (state.worker !== 'chat.received') return finish()
      const chats = turns.filter((x) => x.worker === 'chat.received')
      if (chats.length === 1)
        return [
          {
            name: 'schedule',
            args: {
              target: '@memory',
              title: 'Review orders',
              time: '09:00',
              repeat: 'daily',
              reason: 'Daily check.'
            }
          },
          { name: 'read', args: { project: '@memory', path: 'USER.md', reason: 'Check' } }
        ]
      return finish()
    }
  })
  // decide() alone would allow the schedule; the PA demotion makes it and the
  // Ask inspection approval-requiring, so the batch is rejected whole instead
  // of staging two approvals the way the old inline classification did.
  s.set('schedules.create', 'allow')
  s.set('workspaceRead', 'ask')
  s.receive('ev1', 'Flight to paris confirmed.')
  await s.live.evaluate()
  await s.live.chat('Set up the daily review')
  assert.equal(s.desk.app.pending().length, 0)
  const chats = turns.filter((x) => x.worker === 'chat.received')
  assert.match(chats[1].readerValidationError, /approval-requiring operation/)
})

test('a pending approval blocks every other approval path but not evidence gathering', async (t) => {
  const turns = []
  const s = setup(t, {
    complete: async (c, k, system) => (system.includes('dictionary word') ? 'invoice' : '[4]'),
    proposerTurn: async (c, k, system, state) => {
      turns.push(state)
      if (turns.length === 1) return task('Collect order 42')
      if (turns.length === 2) return task('Email the supplier')
      if (turns.length === 3) return [search(), safe()]
      if (turns.length === 4) return { name: 'ask', args: { question: 'What happened?' } }
      if (turns.length === 5)
        return { name: 'read', args: { project: '@memory', path: 'USER.md', reason: 'Check' } }
      return finish()
    }
  })
  s.set('workspaceRead', 'ask')
  const id = s.receive('ev1', 'Flight to paris confirmed.')
  await s.live.evaluate()
  assert.equal(s.desk.app.pending().length, 1)
  // The second proposal was held, not queued.
  assert.match(turns[2].ownerNotice ?? '', /not queued/)
  // Evidence gathering still runs while the approval is pending.
  assert.equal(turns[3].inputSearch.length, 1)
  assert.deepEqual(
    turns[3].history.map((batch) => batch.map((x) => x.answer)),
    [[4]]
  )
  // A held text answer cannot queue behind the approval either.
  assert.match(turns[4].ownerNotice ?? '', /cannot be queued/)
  // Nor can an Ask inspection.
  assert.match(turns[5].ownerNotice ?? '', /inspection was not queued/)
  assert.equal(turns[5].workspaceResults.length, 0)
  assert.equal(s.desk.app.pending().length, 1)
  assert.equal(s.stateOf(id), 'done')
})
// --------------------- single calls receive the same recoverable guidance

test('a single malformed proposal receives host guidance and another turn', async (t) => {
  const turns = []
  const s = setup(t, {
    complete: async (c, k, system) => (system.includes('dictionary word') ? 'invoice' : '[3]'),
    proposerTurn: async (c, k, system, state) => {
      turns.push(state)
      if (turns.length === 1)
        return {
          name: 'create_task',
          args: { project: '@memory', title: 'Collect order 42', reason: 'Needed.', extra: 'x' }
        }
      if (turns.length === 2) return task('Collect order 42')
      return finish()
    }
  })
  const id = s.receive('ev1', 'Order 42 needs follow-up.')
  await s.live.evaluate()
  assert.equal(turns.length, 3)
  // The validator's own host-authored message, without a redundant tool prefix.
  assert.equal(guidanceOf(turns[1]), 'create_task takes only project, title and a reason.')
  assert.equal(turns[1].turnsUsed, 1)
  const [op] = s.desk.app.pending()
  assert.equal(op.call.tool, 'projects.create_task')
  assert.equal(s.stateOf(id), 'done')
  assert.equal(s.live.b.one('SELECT count(*) AS n FROM review_failures WHERE event=?', id).n, 0)
})

test('a single call to an unoffered tool receives guidance and another turn', async (t) => {
  const turns = []
  const s = setup(t, {
    complete: async (c, k, system) => (system.includes('dictionary word') ? 'invoice' : '[3]'),
    proposerTurn: async (c, k, system, state) => {
      turns.push(state)
      if (turns.length === 1) return { name: 'send_message', args: { reason: 'Try it.' } }
      return finish()
    }
  })
  const id = s.receive('ev1', 'Order 42 needs follow-up.')
  await s.live.evaluate()
  assert.equal(turns.length, 2)
  assert.equal(
    guidanceOf(turns[1]),
    'That tool is unavailable. Choose a currently offered function or finish.'
  )
  assert.equal(s.stateOf(id), 'no_action_needed')
  assert.equal(s.live.b.one('SELECT count(*) AS n FROM review_failures WHERE event=?', id).n, 0)
})

test('a malformed reply receives guidance and never echoes the rejected content', async (t) => {
  const turns = []
  const s = setup(t, {
    complete: async (c, k, system) => (system.includes('dictionary word') ? 'invoice' : '[]'),
    proposerTurn: async (c, k, system, state) => {
      turns.push(state)
      const chatTurns = turns.filter((x) => x.worker === 'chat.received')
      if (state.worker === 'chat.received')
        return chatTurns.length === 1
          ? { name: 'reply', args: { reason: 'Done', message: 'CANARY-REPLY', extra: 'x' } }
          : { name: 'reply', args: { reason: 'Done', message: 'All checked.' } }
      return finish()
    }
  })
  s.receive('ev1', 'Flight confirmed.')
  await s.live.evaluate()
  const id = await s.live.chat('Anything to note?')
  const chatTurns = turns.filter((state) => state.worker === 'chat.received')
  assert.equal(chatTurns.length, 2)
  assert.match(guidanceOf(chatTurns[1]) ?? '', /reply needs a nonempty 'message'/)
  assert.doesNotMatch(JSON.stringify(chatTurns[1]), /CANARY-REPLY/)
  assert.doesNotMatch(JSON.stringify(s.live.b.trace(id)), /CANARY-REPLY/)
  // The corrected reply ends the chat turn.
  assert.equal(s.live.b.trace(id).steps.at(-1).reply, 'All checked.')
})

test('a repeated action receives guidance instead of a duplicate', async (t) => {
  const turns = []
  const s = setup(t, {
    complete: async (c, k, system) => (system.includes('dictionary word') ? 'invoice' : '[3]'),
    proposerTurn: async (c, k, system, state) => {
      turns.push(state)
      if (turns.length <= 2) return task('Collect order 42')
      return finish()
    }
  })
  const id = s.receive('ev1', 'Order 42 needs follow-up.')
  await s.live.evaluate()
  assert.equal(turns.length, 3)
  assert.equal(
    guidanceOf(turns[2]),
    'Do not repeat an action already recorded or proposed this run; choose different work or finish.'
  )
  assert.equal(s.desk.app.pending().length, 1)
  assert.equal(s.stateOf(id), 'done')
})

test('a malformed finish receives guidance and never echoes the rejected content', async (t) => {
  const turns = []
  const s = setup(t, {
    complete: async (c, k, system) => (system.includes('dictionary word') ? 'invoice' : '[3]'),
    proposerTurn: async (c, k, system, state) => {
      turns.push(state)
      if (turns.length === 1)
        return { name: 'no_action_needed', args: { reason: 'Done', body: 'CANARY-PRIVATE' } }
      return finish()
    }
  })
  const id = s.receive('ev1', 'Order 42 needs follow-up.')
  await s.live.evaluate()
  assert.equal(turns.length, 2)
  assert.equal(
    guidanceOf(turns[1]),
    'Remove extra arguments; no_action_needed accepts only an optional short reason.'
  )
  assert.doesNotMatch(JSON.stringify(turns[1]), /CANARY-PRIVATE/)
  assert.doesNotMatch(JSON.stringify(s.live.b.trace(id)), /CANARY-PRIVATE/)
  assert.equal(s.stateOf(id), 'no_action_needed')
  assert.equal(s.live.b.one('SELECT count(*) AS n FROM review_failures WHERE event=?', id).n, 0)
})

// --------------------------------- reader arguments reach detailed validation

test('a single reader call missing its reason reaches the detailed validation', async (t) => {
  const turns = []
  const s = setup(t, {
    complete: async (c, k, system) => (system.includes('dictionary word') ? 'invoice' : '[3]'),
    proposerTurn: async (c, k, system, state) => {
      turns.push(state)
      if (turns.length === 1)
        return {
          name: 'safetype',
          args: { questions: [{ type: 'integer', prompt: 'How many?', min: 0, max: 10 }] }
        }
      return finish()
    }
  })
  const id = s.receive('ev1', 'Order 42 needs follow-up.')
  await s.live.evaluate()
  assert.equal(turns.length, 2)
  assert.equal(
    guidanceOf(turns[1]),
    "safetype: Add a short 'reason' of up to 500 characters explaining what this reader call checks."
  )
  // The invalid request consumed a model turn but no reader round.
  assert.equal(turns[1].turnsUsed, 1)
  assert.deepEqual(turns[1].history, [])
  assert.equal(s.stateOf(id), 'no_action_needed')
})

test('a batch reports every malformed reader call together', async (t) => {
  const turns = []
  const s = setup(t, {
    complete: async (c, k, system) => (system.includes('dictionary word') ? 'invoice' : '[3]'),
    proposerTurn: async (c, k, system, state) => {
      turns.push(state)
      if (turns.length === 1)
        return [
          {
            name: 'safetype',
            args: { questions: [{ type: 'integer', prompt: 'How many?', min: 0, max: 10 }] }
          },
          { name: 'safetype', args: { reason: 'Check it.', questions: [] } }
        ]
      return finish()
    }
  })
  const id = s.receive('ev1', 'Order 42 needs follow-up.')
  await s.live.evaluate()
  assert.equal(turns.length, 2)
  const guidance = guidanceOf(turns[1]) ?? ''
  assert.match(guidance, /safetype: Add a short 'reason'/)
  assert.match(guidance, /safetype: 'questions' must be an array with 1–10 questions\./)
  assert.deepEqual(turns[1].history, [])
  assert.equal(s.stateOf(id), 'no_action_needed')
})

// ------------------------- batch preflight never partially executes a batch

test('a batch whose action cannot be planned executes nothing', async (t) => {
  const turns = []
  const s = setup(t, {
    complete: async (c, k, system) => (system.includes('dictionary word') ? 'invoice' : '[3]'),
    proposerTurn: async (c, k, system, state) => {
      turns.push(state)
      if (turns.length === 1)
        return [
          safe('How many?'),
          {
            name: 'write',
            args: { project: '@memory', path: 'MEMORY.md/sub.md', after: 'x', reason: 'Plan fails' }
          }
        ]
      return finish()
    }
  })
  const id = s.receive('ev1', 'Order 42 needs follow-up.')
  await s.live.evaluate()
  assert.equal(turns.length, 2)
  assert.equal(
    guidanceOf(turns[1]),
    'write: this action cannot be prepared for this review; choose a different action or finish.'
  )
  // Nothing in the batch ran: no reader round, no staged operation, no file.
  assert.deepEqual(turns[1].history, [])
  assert.equal(s.desk.app.pending().length, 0)
  assert.equal(existsSync(join(s.home, 'evil.md')), false)
  assert.equal(s.live.b.one('SELECT count(*) AS n FROM review_failures WHERE event=?', id).n, 0)
  assert.equal(s.stateOf(id), 'no_action_needed')
})

test('PA waits on a child approval in a mixed batch and cannot redeliver the allowed output', async (t) => {
  const turns = []
  let output
  const s = setup(t, {
    deliver: async () => {},
    proposerTurn: async (c, k, system, state) => {
      turns.push(state)
      if (turns.length === 1) return [output, task('Collect order 42')]
      if (turns.length === 2) return output
      return { name: 'reply', args: { message: 'Saved.', reason: 'Done' } }
    }
  })
  mkdirSync(s.watch.path)
  const connection = s.add({ ...s.watch, 'files.create': 'allow' })
  output = { name: 'files_create', args: { connection, name: 'report.md', body: 'text', reason: 'Save it.' } }
  const id = await s.live.chat('Save the report and add the task')
  const [pending] = s.desk.snapshot().pending
  assert.equal(pending.input, id)
  assert.notEqual(pending.event, id)
  assert.equal(turns.length, 1)
  assert.equal(await s.live.decision(pending.token, true), 'executed')
  assert.equal(turns.length, 3)
  assert.equal(turns[1].turnsRemaining, 31)
  assert.match(turns[1].previousActivity.at(-1).result, /projects.create_task: executed/)
  assert.match(guidanceOf(turns[2]), /already|repeat/i)
  assert.equal(s.seen.deliver.length, 1)
})
