import { _electron as electron } from 'playwright-core'
import { mkdtempSync, mkdirSync, writeFileSync, readFileSync } from 'node:fs'
import { tmpdir } from 'node:os'
import { join } from 'node:path'
import { resolve } from 'node:path'
import assert from 'node:assert/strict'
import { createServer } from 'node:http'

const dir = mkdtempSync(join(tmpdir(), 'proposer-smoke-'))
const packaged = process.argv.includes('--packaged')
const app = await electron.launch({
  executablePath: packaged ? resolve('dist/Proposer.app/Contents/MacOS/Proposer') : undefined,
  args: [...(packaged ? [] : ['.']), '--user-data-dir=' + join(dir, 'profile')],
  env: { ...process.env, PROPOSER_HOME: join(dir, 'home') },
  timeout: 15000
})
// Two broken turns exhaust the review's single correction allowance before it fails.
let failNextReview = 0
const proposerTurns = []
// A watcher can finish between the email decision and the next UI refresh.
const lastEmailTurn = () => proposerTurns.findLast((turn) => turn[1].content.includes('A new email'))
const firstBatch = Promise.withResolvers()
const server = createServer((req, res) => {
  if (req.url === '/v1/chat/completions') {
    let body = ''
    req.on('data', (d) => (body += d))
    req.on('end', async () => {
      let content = 'Synthetic PA reply'
      try {
        const request = JSON.parse(body)
        const message = request.messages[1].content
        const snapshot = JSON.parse(request.tools ? message.split('\n').at(-1) : message)
        if (JSON.parse(body).messages[0].content.includes('dictionary word'))
          content = snapshot.text?.includes?.('unclear subject') ? 'message' : 'invoice'
        if (snapshot.question) {
          await firstBatch.promise
          content =
            snapshot.question === 'Summarise the booking.'
              ? 'A booking needs attention.'
              : snapshot.correction
                ? 'cabin 4417'
                : snapshot.text
        }
        if (request.tools) {
          proposerTurns.push(request.messages)
          const answered = request.messages.some((m) => m.role === 'tool')
          const question = snapshot.hint === 'message' ? 'Summarise the booking.' : 'Cabin reference?'
          const file = snapshot.connections?.find((t) => t.tool === 'files.create')
          const fn =
            snapshot.worker === 'chat.received'
              ? file && message.includes('note.txt') && !snapshot.previousActivity.at(-1)?.result
                ? {
                    name: 'files_create',
                    arguments: JSON.stringify({
                      reason: 'Writing the note.',
                      connection: file.connection,
                      name: 'note.txt',
                      body: 'Hello'
                    })
                  }
                : {
                    name: 'reply',
                    arguments: JSON.stringify({ reason: 'Checked', message: 'Synthetic PA reply' })
                  }
              : snapshot.ownerCommand
                ? !snapshot.workspaceResults?.length
                  ? {
                      name: 'read',
                      arguments: JSON.stringify({
                        project: 'test-project',
                        path: 'PROJECT.md',
                        reason: 'Check the project.'
                      })
                    }
                  : snapshot.takenActions?.length
                    ? {
                        name: 'no_action_needed',
                        arguments: JSON.stringify({ reason: 'Reminder saved.' })
                      }
                    : {
                        name: 'write',
                        arguments: JSON.stringify({
                          project: 'test-project',
                          path: 'cabin.md',
                          after: 'Check cabin 4417',
                          reason: 'Save the requested reminder.'
                        })
                      }
                : {
                    name: answered ? 'no_action_needed' : 'ask',
                    arguments: JSON.stringify(answered ? { reason: 'Booking noted.' } : { question })
                  }
          if (failNextReview > 0) {
            failNextReview--
            fn.arguments = '{broken'
          }
          return res.end(
            JSON.stringify({
              choices: [
                {
                  message: {
                    role: 'assistant',
                    content: null,
                    tool_calls: [{ id: 'call1', type: 'function', function: fn }]
                  },
                  finish_reason: 'tool_calls'
                }
              ]
            })
          )
        }
      } catch {}
      res.writeHead(200, { 'content-type': 'application/json' })
      res.end(JSON.stringify({ choices: [{ message: { content }, finish_reason: 'stop' }] }))
    })
  } else if (req.url === '/v1/systemone')
    res.end(JSON.stringify({ answers: { decision: { choice: 'review' } } }))
  else res.writeHead(404).end()
})
try {
  await new Promise((resolve, reject) => server.once('error', reject).listen(0, '127.0.0.1', resolve))
  const page = await app.firstWindow()
  page.setDefaultTimeout(4000)
  page.on('console', (m) => console.log(m.text()))
  await page.waitForTimeout(500)
  page.on('pageerror', (e) => console.error(e.message, e.stack))
  const text = (t) => page.getByText(t, { exact: !t.endsWith('workspace') }).first()
  const click = (t) => text(t).click()
  const nav = (t) => page.locator('aside > button').filter({ hasText: t }).click()
  await page.locator('.account').waitFor()
  await page.screenshot({ scale: 'css', path: join(dir, 'overview.png') })
  console.log(dir)
  await click('Review')
  await click('Approve')
  await text('Completed').waitFor()
  await nav('Approvals')
  const senderRequest = page.locator('.contactReview').filter({ hasText: 'club@example.test' })
  await senderRequest.locator('select').selectOption('both')
  await senderRequest.getByRole('button', { name: 'Allow' }).click()
  await senderRequest.waitFor({ state: 'detached' })
  await nav('Inputs')
  await page.locator('button.input').filter({ hasText: 'Email received' }).first().click()
  for (const role of ['Reader', 'Proposer', 'Policy', 'Approval', 'Execution'])
    await page
      .locator('.inputTimeline article[data-role="' + role + '"]')
      .first()
      .waitFor()
  const firstReader = page.locator('.inputTimeline article').first()
  await firstReader.locator('.stepAnswer').filter({ hasText: 'flight' }).waitFor()
  await firstReader.locator('summary').click()
  await firstReader.getByText('Request JSON').waitFor()
  await firstReader.locator('summary').click()
  await firstReader.scrollIntoViewIfNeeded()
  await page.screenshot({ scale: 'css', path: join(dir, 'history.png') })
  await text('Untrusted original · owner only').waitFor()
  await text('Subject:').waitFor()
  await page.locator('pre').filter({ hasText: 'Please confirm your flight booking.' }).waitFor()
  await page.keyboard.press('Escape')
  await nav('Scheduled')
  for (const name of ['Run Dreamer now', 'Dreamer settings', 'View Dreamer chat'])
    assert.equal(await page.getByRole('button', { name }).count(), 0)
  await click('Show more')
  await page.getByRole('switch', { name: 'assimilation' }).waitFor()
  await page.getByRole('switch', { name: 'anticipation' }).click()
  await page.waitForFunction(
    () => document.querySelector('[aria-label="anticipation"]')?.getAttribute('aria-checked') === 'true'
  )
  await page.getByRole('button', { name: 'Run Dreamer now' }).click()
  await text('Dreaming queued').waitFor()
  await page.getByRole('button', { name: /#\d+ · done/ }).waitFor()
  assert.equal(await page.locator('aside').getByText('Dreamer').count(), 0)
  await page.screenshot({ scale: 'css', path: join(dir, 'scheduled.png') })
  await click('Dreamer settings')
  await click('See last chat')
  await page.getByRole('dialog', { name: 'Dreamer chat' }).getByLabel('Command Dreamer').waitFor()
  await page.keyboard.press('Escape')
  await page.keyboard.press('Escape')
  await text('Review PA conversations').waitFor()
  await page.getByLabel('MEMORY.md limit').waitFor()
  await page.getByLabel('USER.md limit').waitFor()
  await click('Edit prompt')
  const promptEditor = page.getByRole('dialog', { name: 'Agent prompt' })
  await promptEditor.waitFor()
  assert.ok((await promptEditor.getByLabel('Agent prompt').inputValue()).length > 0)
  await promptEditor.getByRole('button', { name: 'Discard' }).click()
  await nav('Settings')
  await page.locator('.settingsNav').getByText('General', { exact: true }).click()
  const modelTimeout = page.getByLabel('Model timeout (minutes)')
  assert.equal(await modelTimeout.inputValue(), '20')
  await modelTimeout.fill('35')
  await page.locator('.pollInterval button').click()
  await page.locator('.pollInterval button:disabled').waitFor()
  await page.locator('.settingsNav').getByText('Prompts').click()
  await page.locator('.settingsNav').getByText('General', { exact: true }).click()
  assert.equal(await modelTimeout.inputValue(), '35')
  await page.locator('.settingsNav').getByText('Prompts').click()
  await text('Proposer tools').waitFor()
  await page.locator('summary').filter({ hasText: 'safetype' }).first().click()
  await text('Proposer triage').waitFor()
  await page.locator('.settingsNav').getByText('Proposer').click()
  const proposalLimit = page.getByLabel('Maximum proposals per input')
  assert.equal(await proposalLimit.inputValue(), '2')
  await proposalLimit.selectOption('3')
  await page.locator('.settingsNav').getByText('General', { exact: true }).click()
  await page.locator('.settingsNav').getByText('Proposer').click()
  assert.equal(await proposalLimit.inputValue(), '3')
  await proposalLimit.selectOption('2')
  await page.locator('.tabs').getByText('Inputs', { exact: true }).click()
  for (const name of ['Disclosure', 'Ask', 'Jev', 'SafeTypes']) {
    const control = page.getByRole('switch', { name, exact: true })
    await control.click()
    await page.getByRole('switch', { name, exact: true, checked: false }).click()
    await page.getByRole('switch', { name, exact: true, checked: true }).waitFor()
  }
  await click('Outputs')
  await page.getByLabel('projects.create_task').selectOption('allow')
  // Saving the quiet period to the polling interval's own value must not collide
  // the two settings' reconciliation keys and duplicate the polling row.
  await page.locator('.settingsNav').getByText('File / Folder Watcher').click()
  const pollInput = page.getByLabel('Poll every (seconds)')
  const waitRow = page.locator('.row.pref').filter({ hasText: 'Wait after a change' })
  await page.getByLabel('Wait after a change (seconds)').fill(await pollInput.inputValue())
  await waitRow.locator('.pollInterval button').click()
  await waitRow.locator('.pollInterval button:disabled').waitFor()
  await page.waitForTimeout(500)
  assert.equal(await page.locator('.row.pref').filter({ hasText: 'Polling interval' }).count(), 1)
  assert.equal(await waitRow.count(), 1)
  await nav('Inputs')
  await click('Add input')
  await click('Process input')
  await text('File change · TASKS.md').waitFor()
  await page.keyboard.press('Escape')
  await nav('To-do')
  await text('Review invoice request').waitFor()
  const invoice = page.locator('.task').filter({ hasText: 'Review invoice request' }).first()
  await invoice.locator('.taskSource + .tag').waitFor()
  const source = invoice.locator('.taskSource')
  const inputTitle = (await source.innerText()).trim()
  await source.click()
  await page.locator('.modal').filter({ hasText: inputTitle }).waitFor()
  await page.keyboard.press('Escape')
  await invoice.locator('.grow').evaluate((label) => {
    const original = label.textContent
    const row = label.closest('.task')
    const height = row.offsetHeight
    label.textContent = 'Review the invoice '.repeat(30) + 'x'.repeat(200)
    if (
      row.offsetHeight <= height ||
      label.scrollWidth > label.clientWidth ||
      row.getBoundingClientRect().right > innerWidth
    )
      throw new Error('Long tasks should wrap within the window')
    label.textContent = original
  })
  await nav('Memory')
  await page.locator('.fileTree button').filter({ hasText: 'MEMORY.md' }).click()
  await click('Edit')
  await page.locator('.editor').fill('Testing versions')
  await click('Save changes')
  await text('File saved').waitFor()
  await click('Version history')
  await page.locator('details').first().click()
  await text('Load this version').waitFor()
  await nav('Chat')
  await click('New chat')
  await page.locator('.threads button.chosen').filter({ hasText: 'New chat' }).waitFor()
  await page.getByLabel('Default chat project').selectOption('home-studio')
  await page.getByLabel('Message', { exact: true }).fill('task Check routing')
  await click('Send')
  await page.locator('.decision').filter({ hasText: 'Home studio / TASKS.md' }).waitFor()
  await page.screenshot({ scale: 'css', path: join(dir, 'chat.png') })
  await page.locator('.decision').getByText('Approve').click()
  await page.locator('.outcome').filter({ hasText: 'executed' }).waitFor()
  await page.locator('.turnSteps summary').filter({ hasText: 'projects.add_task' }).first().click()
  await page.locator('.turnSteps details[open] pre').filter({ hasText: 'Check routing' }).waitFor()
  await page.getByLabel('Message', { exact: true }).fill('note A draft to decline')
  await click('Send')
  await page.locator('.decision').filter({ hasText: 'A draft to decline' }).waitFor()
  await nav('Inputs')
  await page.locator('button.input').filter({ hasText: 'A draft to decline' }).click()
  await click('Review change')
  await click('Reject')
  await text('Rejected').waitFor()
  await nav('To-do')
  await text('Check routing').waitFor()
  assert.match(readFileSync(join(dir, 'home/sample/projects/home-studio/TASKS.md'), 'utf8'), /Check routing/)
  await page.locator('.account').click()
  await click('Open my workspace')
  await page.locator('.account').filter({ hasText: 'My workspace' }).waitFor()
  await nav('Projects')
  assert.equal(await page.locator('.card', { hasText: 'Personal memory' }).count(), 0)
  await click('New project')
  await page.locator('input').fill('Test project')
  await click('Create project')
  await text('Test project').waitFor()
  await click('New folder')
  await page.getByLabel('Name', { exact: true }).fill('Plans')
  await click('Create')
  await text('Plans').waitFor()
  await click('New file')
  await page.getByLabel('Name', { exact: true }).fill('Outline')
  await click('Create')
  await text('Outline.md').waitFor()
  await click('Edit')
  await page.locator('.editor').fill('First milestone')
  await click('Save changes')
  await text('File saved').waitFor()
  await page.screenshot({ scale: 'css', path: join(dir, 'workspace.png') })
  await nav('Settings')
  await page.locator('.settingsNav').getByText('Proposer').click()
  await click('New job')
  await page.getByLabel('Scheduled task title').fill('Check progress')
  await page.locator('.scheduleDialog').screenshot({ scale: 'css', path: join(dir, 'schedule-editor.png') })
  await click('Advanced')
  await page.getByLabel('Time zone', { exact: true }).selectOption('Europe/London')
  await page.getByLabel('Start each run in new chat').click()
  await page.locator('.scheduleDialog').screenshot({ scale: 'css', path: join(dir, 'schedule-advanced.png') })
  await page.getByLabel('Repeat', { exact: true }).selectOption('monthly')
  await page.getByLabel('End repeat', { exact: true }).selectOption('date')
  await page.getByLabel('End date', { exact: true }).fill('2099-12-31')
  await page.getByLabel('Enable scheduled task').click()
  await page.locator('.job').first().getByText('Save', { exact: true }).click()
  await text('Check progress').waitFor()
  await page.locator('.scheduleCard').getByText('Edit', { exact: true }).click()
  assert.equal(await page.getByLabel('Repeat', { exact: true }).inputValue(), 'monthly')
  assert.equal(await page.getByLabel('End date', { exact: true }).inputValue(), '2099-12-31')
  await click('Advanced')
  assert.equal(await page.getByLabel('Time zone', { exact: true }).inputValue(), 'Europe/London')
  assert.equal(await page.getByLabel('Start each run in new chat').getAttribute('aria-checked'), 'true')
  await page.getByLabel('Repeat task', { exact: true }).click()
  assert.equal(await page.getByLabel('End repeat', { exact: true }).count(), 0)
  await page.getByLabel('Close schedule').click()
  const watched = join(dir, 'watched')
  mkdirSync(watched)
  await nav('Settings')
  await page.locator('.settingsNav').getByText('Workspace', { exact: true }).click()
  const sandbox = page.getByRole('switch', { name: 'Sandbox', exact: true })
  for (const name of ['read', 'ls', 'find', 'grep', 'bash', 'edit', 'write'])
    assert.deepEqual(
      await page
        .getByLabel('workspace.' + name)
        .locator('option')
        .allTextContents(),
      ['Deny', 'Ask', 'Allow']
    )
  const grep = page.getByLabel('workspace.grep')
  await grep.selectOption('ask')
  page.once('dialog', (d) => d.accept())
  await sandbox.click()
  await page.locator('[aria-label="Sandbox"][aria-checked="false"]').waitFor()
  assert.equal(await grep.inputValue(), 'ask')
  await grep.selectOption('off')
  await sandbox.click()
  await page.locator('[aria-label="Sandbox"][aria-checked="true"]').waitFor()
  assert.equal(await grep.inputValue(), 'off')
  await grep.selectOption('allow')
  await page.getByLabel('workspace.read').selectOption('ask')
  const extra = join(dir, 'reference.md')
  writeFileSync(extra, 'Synthetic reference')
  // Stub only the native picker. Exercise the real grant and revocation handlers.
  await app.evaluate(({ dialog }, path) => {
    const original = dialog.showOpenDialog
    dialog.showOpenDialog = async () => {
      dialog.showOpenDialog = original
      return { canceled: false, filePaths: [path] }
    }
  }, extra)
  await click('Add files')
  await page
    .locator('.settingsContent')
    .getByText(/reference\.md/)
    .waitFor()
  await page.screenshot({ scale: 'css', path: join(dir, 'workspace-tools.png') })
  await click('Remove access')
  await text('Remove access').waitFor({ state: 'detached' })
  await page.getByLabel('workspace.edit').selectOption('off')
  await page.getByLabel('workspace.edit').selectOption('ask')
  await click('File / Folder Watcher')
  const pollForm = page.locator('.pollInterval').filter({ has: page.getByLabel('Poll every (seconds)') })
  const poll = pollForm.getByLabel('Poll every (seconds)')
  assert.equal(await poll.inputValue(), '10')
  await poll.fill('75')
  await pollForm.getByRole('button').click()
  await pollForm.locator('button:disabled').waitFor()
  // The quiet period is a tool-level setting next to the polling interval.
  const delayForm = page
    .locator('.pollInterval')
    .filter({ has: page.getByLabel('Wait after a change (seconds)') })
  assert.equal(await delayForm.getByLabel('Wait after a change (seconds)').inputValue(), '120')
  await delayForm.getByLabel('Wait after a change (seconds)').fill('3')
  await delayForm.getByRole('button').click()
  await page.locator('.settingsNav').getByText('Email', { exact: true }).click()
  await page.getByLabel('Email address or domain').fill('contact@example.test')
  await click('Add contact')
  const removeContact = page.getByLabel('Remove contact@example.test')
  await removeContact.waitFor()
  const searchContacts = page.getByLabel('Search allowed contacts')
  await searchContacts.fill('absent')
  await text('No matching contacts.').waitFor()
  await searchContacts.fill('CONTACT')
  await removeContact.click()
  await removeContact.waitFor({ state: 'detached' })
  await page.screenshot({ scale: 'css', path: join(dir, 'polling.png') })
  assert.equal(await poll.inputValue(), '60')
  await page.locator('.settingsNav').getByText('Calendar', { exact: true }).click()
  assert.equal(await poll.inputValue(), '60')
  await page.locator('.settingsNav').getByText('File / Folder Watcher', { exact: true }).click()
  assert.equal(await poll.inputValue(), '75')
  await page.locator('.settingsContent').getByText('Add connection').click()
  await page.getByLabel('File or folder path').fill(watched)
  await page.getByRole('switch').click()
  await page.locator('.tabs').getByText('Triggers', { exact: true }).click()
  assert.equal(await poll.count(), 0)
  await click('Save')
  await text('Connection saved').waitFor()
  await click('Check now')
  await text('Listening for new changes').waitFor()
  writeFileSync(join(watched, 'invoice.txt'), 'Sample line for diff')
  await click('Check now')
  // A detected change shows a countdown before it is processed.
  await page.locator('.result').filter({ hasText: 'Waiting ·' }).waitFor()
  await nav('Inputs')
  await page.locator('button.input').filter({ hasText: 'File change' }).filter({ hasText: 'waiting' }).click()
  await page
    .locator('.inputTimeline .stepLabel')
    .filter({ hasText: /^Waiting · \d+ seconds? left$/ })
    .waitFor()
  await page.locator('.fileInput strong').filter({ hasText: 'invoice.txt' }).waitFor({ timeout: 10000 })
  const watcher = page.locator('.inputTimeline [data-role="Watcher"] .stepLabel')
  assert.match(await watcher.innerText(), /^Waited \d+ seconds?$/)
  await click('View Proposer chat')
  const reference = page.locator('.proposerChat .localReference')
  await reference.locator('summary').click()
  assert.match(await reference.locator('code').innerText(), /^[0-9a-f]{64}$/)
  await page.keyboard.press('Escape')
  await click('See more · File diff')
  await page.locator('.fileInput pre').filter({ hasText: '+Sample line for diff' }).waitFor()
  await page.keyboard.press('Escape')
  await nav('Settings')
  await page.locator('.settingsNav').getByText('Events', { exact: true }).click()
  assert.equal(await page.locator('.settingsContent').getByText('Configure', { exact: true }).count(), 0)
  await page.locator('.settingsNav').getByText('Models').click()
  await click('Add regular model')
  await page.getByLabel(/API base URL/).fill('http://127.0.0.1:' + server.address().port + '/v1')
  await page.getByLabel('Model ID').fill('synthetic')
  await page.getByRole('switch', { name: 'Enable model' }).click()
  assert.equal(await page.getByRole('switch', { name: 'PA workspace and tools' }).count(), 0)
  await click('Save')
  await click('Connection saved')
  await click('Test connection')
  await page.locator('.result').filter({ hasText: 'Connected' }).first().waitFor()
  await nav('Chat')
  await page.getByLabel('Message', { exact: true }).fill('Write note.txt in the watcher with content Hello')
  await click('Send')
  await nav('Approvals')
  await page.locator('button', { hasText: 'Review' }).first().waitFor()
  await click('Review')
  await click('Approve')
  await text('Completed').waitFor()
  assert.equal(readFileSync(join(watched, 'note.txt'), 'utf8'), 'Hello')
  await nav('Settings')
  await page.locator('.settingsNav').getByText('Email').click()
  await page.locator('.settingsContent').getByText('Add mailbox').click()
  await page.screenshot({ scale: 'css', path: join(dir, 'mail.png') })
  await page.locator('.settingsNav').getByText('Models').click()
  await click('Add Jev model')
  assert.equal(await page.getByRole('switch', { name: 'PA chat' }).count(), 0)
  await page.getByLabel(/API base URL/).fill('http://127.0.0.1:' + server.address().port + '/v1')
  await page.getByRole('switch', { name: 'Enable model' }).click()
  await click('Save')
  await click('Connection saved')
  await click('Test connection')
  await page.locator('.result').filter({ hasText: 'Connected' }).first().waitFor()
  await nav('Chat')
  await page.getByLabel('Message', { exact: true }).fill('Hello there')
  await click('Send')
  await text('Synthetic PA reply').waitFor()
  const paTurn = page
    .locator('.turnSteps')
    .filter({ has: page.locator('.inputMessage pre').filter({ hasText: /^Hello there$/ }) })
    .last()
  for (const selector of ['.systemPrompt', '.inputMessage']) {
    const details = paTurn.locator(selector).first()
    await details.waitFor()
    assert.equal(await details.getAttribute('open'), null)
  }
  assert.equal(await paTurn.locator('.inputMessage pre').first().textContent(), 'Hello there')
  await nav('Inputs')
  await click('Add input')
  await page.locator('textarea[name=body]').fill('Invoice for cabin 4417. Private remainder.')
  failNextReview = 2
  await click('Process input')
  const failure = page
    .locator('.inputTimeline .reviewFailure')
    .filter({ hasText: 'Malformed tool arguments' })
  await failure.getByRole('button', { name: 'Retry review' }).waitFor()
  assert.equal(await failure.locator('strong').innerText(), 'Error')
  await page
    .locator('.input .tag.red')
    .filter({ hasText: /^Error$/ })
    .first()
    .waitFor()
  await failure.locator('summary').click()
  await page.locator('pre').filter({ hasText: '{broken' }).waitFor()
  await failure.getByRole('button', { name: 'Retry review' }).click()
  // The proposer request should be visible even while the reader is still busy.
  await text('Ask the reader for a specific answer.').waitFor()
  await click('View Proposer chat')
  const chat = page.getByRole('dialog', { name: 'Proposer chat' })
  for (const selector of ['.systemPrompt', '.inputMessage']) {
    const details = chat.locator(selector).first()
    await details.waitFor()
    assert.equal(await details.getAttribute('open'), null)
    await details.locator('summary').click()
  }
  assert.equal(await chat.locator('.systemPrompt pre').first().innerText(), lastEmailTurn()[0].content)
  const intro = await chat.locator('.inputMessage pre').first().innerText()
  assert.match(intro, /^A new email from /)
  const sender = chat.locator('.inputMessage .modelSender').first()
  await sender.waitFor()
  assert.equal(intro.split('"')[1], await sender.textContent())
  assert.match(await chat.locator('.modelContext').first().innerText(), /MEMORY.md/)
  assert.ok(lastEmailTurn()[1].content.includes(intro))
  await page.screenshot({ scale: 'css', path: join(dir, 'system.png') })
  await chat.locator('.stepQuestions').filter({ hasText: 'Cabin reference?' }).waitFor()
  assert.doesNotMatch(await chat.innerText(), /Private remainder/)
  firstBatch.resolve()
  await chat.getByText('Share answer').waitFor()
  await page.keyboard.press('Escape')
  await text('Processing history').waitFor()
  await click('Review disclosure (1)')
  await text('Share answer').waitFor()
  assert.doesNotMatch(JSON.stringify(proposerTurns), /4417|Private remainder/)
  await click('Share answer')
  await page.locator('.inputTimeline .stepLabel').filter({ hasText: 'No action needed' }).waitFor()
  await page.locator('.stepReleased').filter({ hasText: 'cabin 4417' }).waitFor()
  await text('Correction attempt').waitFor()
  await text('Ask the reader for a specific answer.').waitFor()
  await page.locator('.inputTimeline').evaluate((el) => el.scrollIntoView({ block: 'start' }))
  await page.screenshot({ scale: 'css', path: join(dir, 'timeline.png') })
  await click('View Proposer chat')
  await chat.getByText('no_action_needed', { exact: true }).click()
  await chat.locator('details[open] pre').filter({ hasText: 'Booking noted.' }).waitFor()
  await page.screenshot({ scale: 'css', path: join(dir, 'proposer.png') })
  await chat.getByLabel('Command Proposer').fill('Save the cabin number to cabin.md')
  await chat.getByText('Send command').click()
  await chat.locator('.decision').filter({ hasText: 'PROJECT.md' }).getByText('Approve').click()
  await chat.locator('.decision').filter({ hasText: 'cabin.md' }).waitFor()
  await page.screenshot({ scale: 'css', path: join(dir, 'command.png') })
  await chat.locator('.decision').getByText('Approve').click()
  await chat.getByText('Change applied', { exact: true }).waitFor()
  assert.equal(
    readFileSync(join(dir, 'home/workspace/projects/test-project/cabin.md'), 'utf8'),
    'Check cabin 4417'
  )
  await click('Back to input')
  await click('View Proposer chat')
  await chat.getByText('Save the cabin number to cabin.md').waitFor()
  await click('Back to input')
  await text('Processing history').waitFor()
  assert.match(JSON.stringify(lastEmailTurn()), /cabin 4417/)
  assert.doesNotMatch(JSON.stringify(proposerTurns), /Private remainder|Testing versions|First milestone/)
  assert.match(lastEmailTurn()[1].content, /## MEMORY.md[\s\S]*# Test project[\s\S]*A new email/)
  await page.keyboard.press('Escape')
  await page.locator('button.input').filter({ hasText: 'No action needed' }).first().waitFor()
  await click('Add input')
  await page.locator('textarea[name=body]').fill('An unclear subject')
  await click('Process input')
  await text('Share answer').waitFor()
  assert.doesNotMatch(JSON.stringify(proposerTurns), /booking needs attention/)
  await click('Share answer')
  await page.locator('.stepReleased').filter({ hasText: 'A booking needs attention.' }).waitFor()
  await page.locator('.inputTimeline .stepLabel').filter({ hasText: 'No action needed' }).waitFor()
  assert.match(JSON.stringify(lastEmailTurn()), /booking needs attention/)
  await page.keyboard.press('Escape')
  await nav('Scheduled')
  await click('New job')
  await page.getByLabel('Scheduled task title').fill('Check the run history')
  await page.getByLabel('Task time').fill('00:00')
  await page.locator('.scheduleDialog').getByText('Save', { exact: true }).click()
  const card = page.locator('.scheduleCard').filter({ hasText: 'Check the run history' })
  await card.getByText('View Schedule chat').click({ timeout: 12000 })
  await page.getByRole('dialog', { name: 'Schedule chat' }).getByLabel('Command Schedule').waitFor()
  await click('Back to input')
  await page.keyboard.press('Escape')
  await card.getByText(/Run #\d+/).click()
  await text('Processing history').waitFor()
  console.log('Desktop workflows passed')
} finally {
  server.close()
  await app.close()
}
