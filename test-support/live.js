import { mkdtempSync, mkdirSync, rmSync } from 'node:fs'
import { join } from 'node:path'
import { tmpdir } from 'node:os'
import { Desktop } from '../src/desktop.js'
import { Live } from '../src/live.js'

export const fixture = (t, adapters = {}) => {
  const base = mkdtempSync(join(tmpdir(), 'live-test-')),
    home = join(base, 'data'),
    folder = join(base, 'watch')
  mkdirSync(folder)
  const desk = new Desktop(join(home, 'workspace'))
  // Process file changes immediately unless a test opts into the quiet period.
  desk.dispatch('settings', { key: 'watcherDelay', value: 0, base: desk.snapshot().config })
  const live = new Live(
    desk.app,
    home,
    {
      isEncryptionAvailable: () => true,
      encryptString: (s) => Buffer.from(s),
      decryptString: (b) => b.toString()
    },
    {
      proposerTurn: (c, k, system, state) => adapters.complete(c, k, system, JSON.stringify(state)),
      ...adapters
    }
  )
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
  const watch = { type: 'watcher', path: folder }
  const mail = {
    type: 'mail',
    host: 'example.test',
    port: 993,
    smtpPort: 465,
    user: 'me',
    mailbox: 'INBOX'
  }
  return { base, home, folder, live, desk, add, watch, mail }
}

export const agentSetup = (t, adapters, provider = 'reader') => {
  const f = fixture(t, {
    ...adapters,
    complete: async (c, k, system, prompt) => {
      if (system.includes('dictionary word')) return 'invoice'
      return adapters.complete(c, k, system, prompt)
    }
  })
  const brain = f.add({ type: 'model', url: 'https://brain.test/v1', model: 'brain' })
  f.add({ type: 'model', url: 'https://reader.test/v1', model: 'reader', provider })
  const id = f.desk.app.receive({
    id: 'guard',
    from: 'private@example.test',
    body: 'Invoice SECRET 4417 due Tuesday at noon.'
  })
  f.desk.app.drain()
  return { ...f, id, brain }
}
export const askBatch = (questions, name = 'safetype') => {
  if (name === 'text') {
    const [q] = questions
    if (questions.length !== 1 || !['text', 'summary', 'excerpt'].includes(q.type))
      return { name: 'ask', args: { questions } }
    if (q.field === 'note')
      return { name: 'disclosure', args: { reason: 'Owner requested the entire input.' } }
    return { name: 'ask', args: { question: q.prompt } }
  }
  return {
    name,
    args: {
      reason: 'Find the next action.',
      questions,
      ...(name === 'systemone' ? { state: 'Accounts context' } : {})
    }
  }
}
export const finish = () => ({ name: 'no_action_needed', args: { reason: 'Nothing actionable.' } })
export const proposeInvoice = {
  name: 'create_task',
  args: { reason: 'Payment requested.', project: '@memory', title: 'Review invoice request' }
}
