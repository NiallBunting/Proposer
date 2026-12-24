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
let drawTile = false
let failNextReview = false
let reviewingInvoice = false
const proposerTurns = []
const firstThought = Promise.withResolvers()
const nextFragment = Promise.withResolvers()
const secondThought = Promise.withResolvers()
// A watcher can finish between the email decision and the next UI refresh.
const lastEmailTurn = () => proposerTurns.findLast((turn) => turn[1].content.includes('A new email'))
const firstBatch = Promise.withResolvers()
const reviewThought = Promise.withResolvers()
const server = createServer((req, res) => {
  if (req.url === '/v1/chat/completions') {
    let body = ''
    req.on('data', (d) => (body += d))
    req.on('end', async () => {
      let content = 'Synthetic PA reply'
      try {
        const request = JSON.parse(body)
        if (request.tool_choice === 'auto') {
          const review = JSON.parse(request.messages[1].content.split('## New input\n\n')[1].split('\n\n')[0])
          if (review.role !== 'Proposer' || !review.turns[0].request?.startsWith('A new email')) {
            res.writeHead(200, { 'content-type': 'application/json' })
            return res.end(
              JSON.stringify({ choices: [{ message: { content: 'No change.' }, finish_reason: 'stop' }] })
            )
          }
          const fn = {
            name: 'edit',
            arguments: JSON.stringify({
              reason: 'Make the next step clearer.',
              project: '@memory',
              path: 'SOUL.md',
              before: review['SOUL.md'].trim(),
              after: review['SOUL.md'].trim().replace('last action', 'next action')
            })
          }
          res.writeHead(200, { 'content-type': 'application/json' })
          return res.end(
            JSON.stringify({
              choices: [
                {
                  message: { tool_calls: [{ id: 'review', type: 'function', function: fn }] },
                  finish_reason: 'tool_calls'
                }
              ]
            })
          )
        }
        const message = request.messages[1].content
        const parts = message.split('\n\n')
        const snapshot = JSON.parse(
          request.tools ? parts.findLast((part) => part.startsWith('{"turnBudget":')) : message
        )
        if (request.tools) {
          snapshot.workspaceResults = request.messages.filter((m) => m.tool_call_id?.startsWith('workspace_'))
          snapshot.inputSearch = []
          snapshot.takenActions = []
          for (const content of [
            parts.at(-1),
            ...request.messages
              .slice(2)
              .filter((m) => m.role === 'user')
              .map((m) => m.content)
          ]) {
            if (!content.startsWith('{"added":')) continue
            const { added } = JSON.parse(content)
            snapshot.inputSearch.push(...(added.inputSearch || []))
            snapshot.takenActions.push(...(added.takenActions || []))
          }
        }
        if (JSON.parse(body).messages[0].content.includes('dictionary word'))
          content = snapshot.text?.includes?.('unclear subject')
            ? 'message'
            : snapshot.text?.includes?.('private reply')
              ? 'letter'
              : 'invoice'
        if (snapshot.to === 'email_draft')
          content = JSON.stringify({ subject: 'Draft subject', body: 'Owner-only draft canary' })
        if (snapshot.question) {
          await firstBatch.promise
          content =
            snapshot.question === 'Summarise the booking.'
              ? 'A booking needs attention.'
              : typeof snapshot.text === 'object'
                ? 'The invoice was updated.'
                : snapshot.correction
                  ? 'cabin 4417'
                  : snapshot.text
        }
        if (request.tools) {
          proposerTurns.push(request.messages)
          const answered = request.messages.some((m) => m.role === 'tool')
          const question = reviewingInvoice
            ? 'What changed in the invoice?'
            : snapshot.hint === 'message'
              ? 'Summarise the booking.'
              : 'Cabin reference?'
          const file = snapshot.connections?.find((t) => t.tool === 'files.create')
          const fn =
            snapshot.worker === 'chat.received'
              ? file &&
                snapshot.description?.includes('note.txt') &&
                !snapshot.previousActivity.at(-1)?.result
                ? {
                    name: 'pipe',
                    arguments: JSON.stringify({
                      reason: 'Writing the note.',
                      steps: [
                        { name: 'read', args: { project: '@memory', path: 'sample.md' } },
                        {
                          name: 'files_create',
                          into: 'body',
                          args: { connection: file.connection, name: 'note.txt' }
                        }
                      ]
                    })
                  }
                : {
                    name: 'reply',
                    arguments: JSON.stringify({
                      reason: 'Checked',
                      message: 'Synthetic PA reply',
                      progress: { objective: 'Check the reservation', completed: ['Located booking'] }
                    })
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
          if (snapshot.hint === 'letter') {
            fn.name = snapshot.takenActions.length ? 'no_action_needed' : 'pipe'
            fn.arguments = JSON.stringify(
              snapshot.takenActions.length
                ? { reason: 'Draft ready' }
                : {
                    reason: 'Draft only',
                    steps: [{ name: 'email_draft', args: { transform: 'Prepare a reply' } }]
                  }
            )
          }
          if (snapshot.worker === 'task.due') {
            fn.name = drawTile ? 'notify_draw' : 'notify_user'
            fn.arguments = JSON.stringify({
              title: drawTile ? 'Task chart' : 'Morning briefing',
              ...(drawTile && {
                columns: 1,
                rows: 2,
                expiresAt: new Date(Date.now() + 3600000).toISOString(),
                tabs: ['Today', 'Tomorrow'],
                html: '<b>Open tasks</b>',
                script: 'return html + "<p>" + tab + " totals</p>"',
                bars: [{ label: 'Tasks', value: 3 }]
              }),
              message: '<img src=x onerror=alert(1)>',
              reason: 'Scheduled summary'
            })
          }
          if (snapshot.source === 'file change' && !reviewingInvoice) {
            fn.name = 'no_action_needed'
            fn.arguments = JSON.stringify({ reason: 'Watcher output' })
          } else if (failNextReview) {
            // Malformed tool calls are recoverable within the turn budget.
            // A provider failure exercises the owner's retry flow.
            failNextReview = false
            res.writeHead(503)
            return res.end()
          }
          if (request.stream && snapshot.source === 'email' && fn.name === 'ask') {
            res.writeHead(200, { 'content-type': 'text/event-stream' })
            res.write('data: {"choices":[{"delta":{"reasoning_text":"Checking the email"}}]}\n\n')
            await reviewThought.promise
            const delta = { tool_calls: [{ index: 0, type: 'function', function: fn }] }
            return res.end(
              'data: ' +
                JSON.stringify({ choices: [{ delta, finish_reason: 'tool_calls' }] }) +
                '\n\ndata: [DONE]\n\n'
            )
          }
          if (snapshot.description === 'Hello there' && request.stream) {
            const first = !snapshot.inputSearch.length
            const call = first
              ? {
                  name: 'search_inputs',
                  arguments: JSON.stringify({ query: 'cabin', reason: 'Find the booking' })
                }
              : !snapshot.workspaceResults.length
                ? {
                    name: 'query_sql',
                    arguments: JSON.stringify({
                      query: 'SELECT count(*) FROM inputs',
                      reason: 'Count earlier inputs'
                    })
                  }
                : fn
            res.writeHead(200, { 'content-type': 'text/event-stream' })
            const emit = (delta, finish_reason = null) =>
              res.write('data: ' + JSON.stringify({ choices: [{ delta, finish_reason }] }) + '\n\n')
            emit({
              reasoning_text: first ? 'Searching' : call.name === 'query_sql' ? 'Counting' : 'Synthetic'
            })
            await (first ? firstThought : secondThought).promise
            emit({ reasoning_content: first ? ' for details' : ' detail' })
            if (first) await nextFragment.promise
            emit({ tool_calls: [{ index: 0, type: 'function', function: call }] }, 'tool_calls')
            return res.end('data: [DONE]\n\n')
          }
          return res.end(
            JSON.stringify({
              choices: [
                {
                  message: {
                    role: 'assistant',
                    content: null,
                    reasoning_content: 'Synthetic detail',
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
  const nav = (t) => page.locator('aside > button, .chatLinks > button').filter({ hasText: t }).click()
  await page.locator('.account').waitFor()
  const viewport = await page.context().newCDPSession(page)
  for (const width of [940, 1680]) {
    await viewport.send('Emulation.setDeviceMetricsOverride', {
      width,
      height: 800,
      deviceScaleFactor: 1,
      mobile: false
    })
    for (const name of [
      'Inbox',
      'To-do',
      'Projects',
      'Memory',
      'Chat',
      'Inputs',
      'Scheduled',
      'Settings',
      'Overview'
    ]) {
      await nav(name)
      const fits = await page.locator('main').evaluate((main) => {
        const preview = main.querySelector('.input .grow')
        const original = preview?.textContent
        if (preview) preview.textContent = 'x'.repeat(500)
        const result =
          main.firstElementChild.offsetWidth === main.clientWidth &&
          [main, ...main.querySelectorAll('.row')].every((el) => el.scrollWidth <= el.clientWidth) &&
          (!preview || getComputedStyle(preview).textOverflow === 'ellipsis')
        if (preview) preview.textContent = original
        return result
      })
      assert.ok(fits, `${name} should fit at ${width}px`)
    }
  }
  await viewport.send('Emulation.clearDeviceMetricsOverride')
  await page.screenshot({ scale: 'css', path: join(dir, 'overview.png') })
  console.log(dir)
  const chatRow = page.locator('.chatLinks')
  const chatActions = () =>
    chatRow
      .locator(':scope > button[aria-label]')
      .evaluateAll((buttons) => buttons.map((button) => getComputedStyle(button).opacity))
  // Electron can run in the background where macOS suppresses pointer hover.
  await viewport.send('DOM.enable')
  await viewport.send('CSS.enable')
  const { root } = await viewport.send('DOM.getDocument')
  const { nodeId } = await viewport.send('DOM.querySelector', { nodeId: root.nodeId, selector: '.chatLinks' })
  const hoverChat = (hover) =>
    viewport.send('CSS.forcePseudoState', { nodeId, forcedPseudoClasses: hover ? ['hover'] : [] })
  assert.deepEqual(await chatActions(), ['0', '0'])
  await hoverChat(true)
  assert.deepEqual(await chatActions(), ['1', '1'])
  await page.getByRole('button', { name: 'New chat', exact: true }).click()
  await page.locator('.threads button.chosen').filter({ hasText: 'New chat' }).waitFor()
  await hoverChat(false)
  await page.getByLabel('Archive chat', { exact: true }).click()
  await page.locator('.threads button').filter({ hasText: 'New chat' }).waitFor({ state: 'hidden' })
  assert.deepEqual(await chatActions(), ['0', '0'])
  await hoverChat(true)
  await page.getByLabel('Chat options').click()
  await hoverChat(false)
  await viewport.detach()
  const trigger = await page.getByLabel('Chat options').boundingBox()
  const popup = await page.locator('#chatOptions').boundingBox()
  assert.ok(Math.abs(popup.x - trigger.x) < 1, 'Chat menu aligns with the options button')
  assert.ok(Math.abs(popup.y - trigger.y - trigger.height - 4) < 1, 'Chat menu opens below the button')
  await page.locator('#chatOptions button').click()
  await page.getByRole('heading', { name: 'Archived chats' }).waitFor()
  await page.screenshot({ scale: 'css', path: join(dir, 'archive.png') })
  await page.locator('main .row').filter({ hasText: 'New chat' }).click()
  await page.getByLabel('Restore chat').click()
  await page.locator('.threads button.chosen').filter({ hasText: 'New chat' }).waitFor()
  const composer = page.getByLabel('Message', { exact: true })
  await composer.fill('Unsent message')
  await nav('Overview')
  await nav('Chat')
  assert.equal(await composer.inputValue(), 'Unsent message')
  await composer.fill('')
  // A chat the owner never wrote to leaves nothing behind once they move on.
  await nav('Overview')
  await nav('Chat')
  await page.locator('.threads button').filter({ hasText: 'New chat' }).waitFor({ state: 'hidden' })
  await nav('Overview')
  await page
    .locator('.approval')
    .filter({ hasText: 'Requesting permission to create task “Review flight request' })
    .filter({ hasText: 'Triggered by' })
    .waitFor()
  await click('Review')
  await page.locator('.approvalDiff .addition').first().waitFor()
  await click('Approve')
  await text('Completed').waitFor()
  await nav('Inbox')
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
  await text('Scheduled tasks').waitFor()
  assert.equal(await page.locator('.toolCatalog').count(), 0)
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
  const temporary = page.locator('.threads button').first()
  await temporary.filter({ hasText: 'Dreamer chat' }).waitFor()
  await page.getByLabel('Message', { exact: true }).waitFor()
  await nav('Chat')
  assert.equal(await page.locator('.threads button').filter({ hasText: 'Dreamer chat' }).count(), 0)
  await nav('Settings')
  await page.locator('.settingsNav').getByText('Dreamer').click()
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
  await page.locator('.settingsNav').getByText('Devices').click()
  await click('Add device')
  const qr = page.getByRole('img', { name: 'Pairing QR code' })
  await qr.waitFor({ timeout: 15000 })
  assert.ok((await qr.boundingBox()).width >= 250)
  await page.locator('.settingsContent').getByText('Cancel', { exact: true }).click()
  await qr.waitFor({ state: 'detached' })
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
  const hint = readFileSync(new URL('../prompts/hint_word_agent.md', import.meta.url), 'utf8').trim()
  assert.equal((await page.locator('.promptView').nth(2).textContent()).trim(), hint)
  const toolNames = await page.locator('.toolCatalog summary strong').allTextContents()
  assert.ok(toolNames.includes('notify.draw (notify_draw)'))
  assert.ok(toolNames.includes('notify.user (notify_user)'))
  await page.locator('summary').filter({ hasText: 'safetype' }).first().click()
  await text('Proposer triage').waitFor()
  await page.locator('.settingsNav').getByText('Proposer').click()
  assert.equal(await page.getByLabel('Maximum proposals per input').count(), 0)
  assert.equal(await page.getByLabel('Maximum model turns per review').inputValue(), '32')
  await page.locator('.tabs').getByText('Inputs', { exact: true }).click()
  for (const name of ['Disclosure', 'Ask', 'Jev', 'SafeTypes']) {
    const control = page.getByRole('switch', { name, exact: true })
    await control.click()
    await page.getByRole('switch', { name, exact: true, checked: false }).click()
    await page.getByRole('switch', { name, exact: true, checked: true }).waitFor()
  }
  await click('Outputs')
  await page
    .getByText(/email\.send · /)
    .first()
    .waitFor()
  const widgetAccess = page.locator('.pref').filter({ has: page.getByLabel('notify.draw', { exact: true }) })
  assert.match(await widgetAccess.innerText(), /Proposer · Scheduled · Dreamer · PA chat/)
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
  const applied = page.locator('.stepCall').filter({ has: page.getByLabel('Applied changes') })
  await applied.locator('.addition').filter({ hasText: 'Review invoice request' }).waitFor()
  await applied.locator('.fileLink').click()
  await page.locator('.editorPane').filter({ hasText: 'Review invoice request' }).waitFor()
  await page.locator('.editorPane small').filter({ hasText: 'Dreamer can review open tasks' }).waitFor()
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
  await page.locator('.fileTree button').filter({ hasText: 'SOUL.md' }).click()
  await click('Set up with PA')
  await composer.waitFor()
  assert.match(
    await composer.inputValue(),
    /“What would you like me to be for you\?” Then wait for my answer/
  )
  assert.doesNotMatch(await composer.inputValue(), /Start with my most important goal/)
  assert.match(await composer.inputValue(), /Update SOUL\.md when you think it's relevant\.$/)
  await composer.fill('')
  await nav('Memory')
  await page.locator('.fileTree button').filter({ hasText: 'MEMORY.md' }).click()
  await click('Edit')
  await page.locator('.editorPane small').filter({ hasText: 'Dreamer can maintain this file' }).waitFor()
  await page.locator('.editor').fill('Testing versions')
  await click('Save changes')
  await text('File saved').waitFor()
  await click('Version history')
  await page.locator('details').first().click()
  await text('Load this version').waitFor()
  await nav('Chat')
  await page.getByLabel('Default chat project').selectOption('home-studio')
  await page.getByLabel('Message', { exact: true }).fill('task Check routing')
  await click('Send')
  await page.locator('.decision').filter({ hasText: 'Home studio / TASKS.md' }).waitFor()
  await page.screenshot({ scale: 'css', path: join(dir, 'chat.png') })
  await page.locator('.decision').getByText('Approve').click()
  await page.locator('.decision').waitFor({ state: 'hidden' })
  await page.locator('.chatWork > summary').last().click()
  await page.locator('.chatWork summary').filter({ hasText: 'projects.add_task' }).first().click()
  await page.locator('.chatWork details[open] pre').filter({ hasText: 'Check routing' }).waitFor()
  await page.getByLabel('Message', { exact: true }).fill('done Check routing')
  await click('Send')
  await nav('Inbox')
  await page.locator('.approval').filter({ hasText: 'mark task complete' }).click()
  const reviewDialog = page.getByRole('dialog')
  await reviewDialog.locator('.removal').filter({ hasText: '-- [ ] Check routing' }).waitFor()
  await reviewDialog.locator('.addition').filter({ hasText: '+- [x] Check routing' }).waitFor()
  await reviewDialog.getByText('View chat').click()
  await page.locator('.decision').getByText('Reject').click()
  await page.locator('.decision').waitFor({ state: 'hidden' })
  const decision = page.locator('.decision')
  for (const task of ['Existing schedule', 'New reminder']) {
    await page.getByLabel('Message', { exact: true }).fill('schedule 08:15 ' + task)
    await click('Send')
    await decision.getByText(task, { exact: true }).waitFor()
    if (task === 'New reminder') {
      assert.match(await decision.innerText(), /Daily at 08:15/)
      assert.doesNotMatch(await decision.innerText(), /Existing schedule/)
      await decision.getByText('Details').click()
      await reviewDialog.getByText(task, { exact: true }).waitFor()
      assert.doesNotMatch(await reviewDialog.textContent(), /Existing schedule/)
      await reviewDialog.getByText('Reject').click()
    } else await decision.getByText('Approve').click()
    await decision.waitFor({ state: 'hidden' })
  }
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
  await page.locator('.md p').click()
  assert.equal(await page.locator('.editorPane small').count(), 0)
  await page.keyboard.type('### test')
  await page.keyboard.press('Enter')
  await page.locator('.md h3').filter({ hasText: 'test' }).waitFor()
  await page.keyboard.type('Next line')
  await page.keyboard.press('Enter')
  await page.keyboard.type('- [ ] Try it')
  await page.keyboard.press('Enter')
  await page.getByRole('checkbox', { name: 'Try it' }).waitFor()
  await page.keyboard.type('Last line')
  await click('Edit')
  assert.equal(await page.locator('.editor').inputValue(), '### test\nNext line\n- [ ] Try it\nLast line')
  await click('Live preview')
  await page.locator('.md p').first().fill('## Updated')
  await page.keyboard.press('ArrowDown')
  await page.locator('.md h2').filter({ hasText: 'Updated' }).waitFor()
  await page.locator('.md [data-line="2"]:focus').waitFor()
  await page.locator('.md p').last().click()
  await page.keyboard.press('Home')
  for (let i = 0; i < 4; i++) await page.keyboard.press('ArrowRight')
  await page.keyboard.press('Enter')
  await page.keyboard.type('New')
  await click('Edit')
  assert.equal(
    await page.locator('.editor').inputValue(),
    '### test\n## Updated\n- [ ] Try it\nLast\nNew line'
  )
  await page.locator('.editor').fill('# Plan\n\n- [ ] First milestone\n- [ ] Second')
  await click('Live preview')
  await page.getByRole('checkbox', { name: 'First milestone' }).check()
  const heading = page.locator('.md h1')
  const taskLine = page.locator('.md li .liveText').last()
  const beforeEdit = await taskLine.boundingBox()
  await heading.click()
  await page.keyboard.press('End')
  await page.keyboard.type('s')
  await taskLine.click()
  assert.deepEqual(await taskLine.boundingBox(), beforeEdit)
  assert.equal(await taskLine.innerText(), '- [ ] Second')
  assert.equal(await page.getByText('Add a line', { exact: true }).count(), 0)
  assert.ok(
    await taskLine.evaluate((line) => {
      const marker = getComputedStyle(line.firstElementChild)
      const label = getComputedStyle(line)
      return marker.font === label.font && marker.color === label.color
    })
  )
  await page.keyboard.press('Home')
  await page.keyboard.press('ArrowRight')
  await page.keyboard.press('Delete')
  assert.equal(await taskLine.innerText(), '-[ ] Second')
  assert.ok(await taskLine.evaluate((line) => line.matches(':focus[data-plain]')))
  await page.keyboard.type(' ')
  assert.equal(await taskLine.innerText(), '- [ ] Second')
  assert.equal(await taskLine.getAttribute('data-plain'), null)
  await page.keyboard.press('ArrowRight')
  await page.keyboard.press('Delete')
  await page.keyboard.type('x')
  await page.keyboard.press('Escape')
  assert.ok(await page.getByRole('checkbox', { name: 'Second' }).isChecked())
  await taskLine.click()
  await taskLine.fill('Next milestone')
  await page.keyboard.press('Escape')
  const plainLine = page.locator('.md p').filter({ hasText: 'Next milestone' })
  await plainLine.click()
  await plainLine.fill('- [ ] Next milestone')
  await page.keyboard.press('Escape')
  assert.equal(await page.getByRole('checkbox', { name: 'Next milestone' }).isChecked(), false)
  await click('Edit')
  assert.equal(
    await page.locator('.editor').inputValue(),
    '# Plans\n\n- [x] First milestone\n- [ ] Next milestone'
  )
  await click('Save changes')
  await text('File saved').waitFor()
  await page.getByLabel('Rename file', { exact: true }).click()
  await page.getByLabel('Name', { exact: true }).fill('Steps.md')
  await click('Rename')
  await page.locator('[title="Plans/Steps.md"]').waitFor()
  await nav('Memory')
  await nav('Projects')
  await text('Test project').click()
  await page.getByLabel('Expand Plans').waitFor()
  assert.equal(await page.locator('.fileTree').getByText('Steps.md').count(), 0)
  await page.getByLabel('Expand Plans').click()
  await page.locator('[title="Plans/Steps.md"]').dragTo(page.locator('.fileTree > button'))
  await page.locator('[title="Steps.md"]').waitFor()
  await page.getByLabel('Hide files').click()
  await page.getByLabel('Show files').click()
  await page.screenshot({ scale: 'css', path: join(dir, 'workspace.png') })
  page.once('dialog', (dialog) => dialog.accept())
  await page.getByLabel('Delete file', { exact: true }).click()
  await page.locator('.fileTree [title="Steps.md"]').waitFor({ state: 'detached' })
  await page.locator('.fileTree [title="Plans"]').click()
  page.once('dialog', (dialog) => dialog.accept())
  await page.getByLabel('Delete folder', { exact: true }).click()
  await page.locator('.fileTree [title="Plans"]').waitFor({ state: 'detached' })
  await nav('Settings')
  await page.locator('.settingsNav').getByText('Proposer').click()
  await click('New job')
  await page.getByLabel('Scheduled task title').fill('Check progress')
  const scheduleTrigger = page.getByLabel('Schedule trigger')
  await scheduleTrigger.selectOption('file')
  assert.equal(await page.getByLabel('Task time').count(), 0)
  await page.getByLabel('File input number').fill('42')
  await scheduleTrigger.selectOption('clock')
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
  await page
    .locator('.scheduleCard')
    .filter({ hasText: 'Check progress' })
    .getByText('Edit', { exact: true })
    .click()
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
  for (const name of ['read', 'ls', 'find', 'grep', 'bash', 'edit', 'write', 'rm'])
    assert.deepEqual(
      await page
        .getByLabel('workspace.' + name)
        .locator('option')
        .allTextContents(),
      ['edit', 'write', 'rm'].includes(name)
        ? ['Deny', 'Ask for all', 'Ask for outside', 'Allow']
        : ['Deny', 'Ask', 'Allow']
    )
  await page.getByLabel('workspace.rm').selectOption('askOutside')
  await page.getByLabel('workspace.rm').selectOption('ask')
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
  await page.getByLabel('workspace.read').selectOption('allow')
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
  assert.equal(await page.getByLabel('Read ahead (days)').inputValue(), '90')
  await page.locator('.settingsNav').getByText('Browser', { exact: true }).click()
  assert.equal(await poll.inputValue(), '300')
  await page.locator('.settingsContent').getByText('Add connection').click()
  await page.getByLabel('Page to watch (optional)').fill('https://example.org/news')
  await page.locator('.tabs').getByText('Tools', { exact: true }).click()
  await page.getByLabel(/Search with DuckDuckGo/).selectOption('off')
  await click('Save')
  await text('Connection saved').waitFor()
  await page.locator('.tabs').getByText('Tools', { exact: true }).click()
  assert.equal(await page.getByLabel(/Search with DuckDuckGo/).inputValue(), 'off')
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
  // A background check can establish the baseline before Check now runs.
  await page
    .locator('.result')
    .filter({ hasText: /^(Listening for new changes|0 input\(s\) checked) ·/ })
    .waitFor()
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
  const chat = page.locator('.conversation')
  const inputBar = chat.locator('.sourceBar')
  await chat.locator('.chatWork > summary').first().click()
  const reference = chat.locator('.localReference')
  await reference.locator('summary').click()
  assert.match(await reference.locator('code').innerText(), /^[0-9a-f]{64}$/)
  await inputBar.click()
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
  writeFileSync(join(dir, 'home/workspace/memory/sample.md'), 'Hello')
  await page.getByLabel('Message', { exact: true }).fill('Write note.txt in the watcher with content Hello')
  await click('Send')
  await page.locator('.decision .pipeBadge').waitFor()
  await nav('Inbox')
  const pipeCard = page.locator('.approval').filter({ hasText: 'note.txt' })
  await pipeCard.getByText('Pipe · Untrusted input').waitFor()
  await pipeCard.getByText('Review').click()
  await page.locator('.modal .pipeReview summary').click()
  await page.locator('.modal .pipeReview pre').filter({ hasText: 'sample.md' }).waitFor()
  await page.locator('.modal .pipeCurrent').filter({ hasText: 'result → body' }).waitFor()
  await click('Approve')
  await text('Completed').waitFor()
  assert.equal(readFileSync(join(watched, 'note.txt'), 'utf8'), 'Hello')
  await nav('Settings')
  await page.locator('.settingsNav').getByText('Workspace', { exact: true }).click()
  await page.getByLabel('workspace.read').selectOption('ask')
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
  failNextReview = true
  await page.getByLabel('Message', { exact: true }).fill('Hello there')
  await click('Send')
  const resume = page.getByRole('button', { name: 'Continue', exact: true })
  await resume.click()
  await page.locator('.chatWork[open] > summary').filter({ hasText: 'Working' }).waitFor()
  const liveWork = page.locator('.chatWork[open]').last()
  await liveWork.getByText('Searching', { exact: true }).waitFor()
  const messageBox = page.getByLabel('Message', { exact: true })
  async function cancelWaiting(mode) {
    await messageBox.fill('Withdraw this message')
    await click(mode)
    const waiting = chat.locator('.waitingMessage').filter({ hasText: 'Withdraw this message' })
    await waiting.waitFor()
    const cancel = waiting.getByRole('button', { name: /Cancel/ })
    await messageBox.hover()
    assert.equal(await cancel.evaluate((el) => getComputedStyle(el).opacity), '0')
    await waiting.hover()
    assert.equal(await cancel.evaluate((el) => getComputedStyle(el).opacity), '1')
    await cancel.click()
    await waiting.waitFor({ state: 'detached' })
  }
  await cancelWaiting('Steer')
  await messageBox.fill('Check the flight first')
  await click('Steer')
  await chat.locator('.chatQueue').filter({ hasText: 'Check the flight first' }).waitFor()
  firstThought.resolve()
  await liveWork.getByText('Searching for details', { exact: true }).waitFor()
  nextFragment.resolve()
  await liveWork.getByText('Counting', { exact: true }).waitFor()
  await liveWork.getByText('Searching for details').waitFor({ state: 'hidden' })
  const toolRow = liveWork.locator('.workTool summary').filter({ hasText: 'Find the booking' })
  await toolRow.locator('svg.lucide-box').waitFor()
  assert.match(await toolRow.innerText(), /search_inputs/)
  await toolRow.click()
  await liveWork.locator('pre').filter({ hasText: 'cabin' }).waitFor()
  await cancelWaiting('After yield')
  await messageBox.fill('projects')
  await click('After yield')
  await chat.locator('.chatQueue').filter({ hasText: '1. projects' }).waitFor()
  secondThought.resolve()
  await resume.waitFor({ state: 'hidden' })
  await text('Synthetic PA reply').waitFor()
  const checklist = chat.locator('details').filter({ hasText: 'Progress · Check the reservation' }).last()
  await checklist.locator('summary').first().click()
  await checklist.getByText('Located booking', { exact: true }).waitFor()
  const paTurn = page.locator('.chatWork').filter({ hasText: 'Find the booking' }).last()
  await paTurn.getByText('Checked', { exact: true }).waitFor({ state: 'attached' })
  const sqlResult = proposerTurns
    .flat()
    .find((m) => m.tool_call_id === 'workspace_1' && m.content.includes('count(*)'))
  assert.ok(sqlResult && JSON.parse(sqlResult.content).rows[0][0] > 0)
  assert.equal(await paTurn.getAttribute('open'), null)
  assert.equal(await paTurn.locator('.systemPrompt, .inputMessage').count(), 0)
  await paTurn.locator(':scope > summary').click()
  await paTurn.getByText('Checked', { exact: true }).waitFor()
  await paTurn.getByText('Thinking details').last().click()
  await paTurn.getByText('Synthetic detail').waitFor()
  await chat.locator('.me').filter({ hasText: 'projects' }).last().waitFor({ timeout: 10000 })
  await nav('Inputs')
  await click('Add input')
  writeFileSync(
    join(dir, 'home/workspace/memory/SOUL.md'),
    Array.from({ length: 31 }, (_, i) =>
      i === 15 ? 'Lead with the last action.' : 'Context line ' + i
    ).join('\n')
  )
  await page.locator('textarea[name=body]').fill('Invoice for cabin 4417. Private remainder.')
  failNextReview = true
  await click('Process input')
  const failure = page.locator('.inputTimeline .reviewFailure').filter({ hasText: 'HTTP 503' })
  await failure.getByRole('button', { name: 'Retry review' }).waitFor()
  assert.equal(await failure.locator('strong').innerText(), 'Error')
  await page
    .locator('.input .tag.red')
    .filter({ hasText: /^Error$/ })
    .first()
    .waitFor()
  await failure.locator('summary').click()
  await failure.locator('pre').filter({ hasText: 'HTTP 503' }).waitFor()
  await failure.getByRole('button', { name: 'Retry review' }).click()
  await click('View Proposer chat')
  await chat.locator('.chatWork[open]').getByText('Checking the email', { exact: true }).waitFor()
  await cancelWaiting('After yield')
  reviewThought.resolve()
  await temporary.filter({ hasText: 'Proposer chat' }).waitFor()
  assert.match(
    await chat.locator('.availableTools li').filter({ hasText: 'notify.draw' }).first().textContent(),
    /notify_draw/
  )
  for (const selector of ['.systemPrompt', '.inputMessage']) {
    const details = chat.locator(selector).first()
    await details.waitFor()
    assert.equal(await details.getAttribute('open'), null)
    await details.locator('summary').click()
  }
  assert.equal(await chat.locator('.systemPrompt pre').first().innerText(), lastEmailTurn()[0].content)
  const tools = chat.locator('.activity').filter({ hasText: 'Available tools' }).first()
  const messages = chat.locator('.messages')
  const fits = () => messages.evaluate((el) => el.scrollWidth <= el.clientWidth)
  assert.ok(await fits())
  await tools.locator('summary').click()
  const names = tools.locator('.availableTools li')
  await names.first().waitFor()
  assert.equal(await tools.locator('summary span').innerText(), String(await names.count()))
  assert.ok(await fits())
  await messages.evaluate((el) => (el.style.maxWidth = '480px'))
  assert.ok(await fits())
  await tools.locator('summary').click()
  assert.ok(await fits())
  await messages.evaluate((el) => el.style.removeProperty('max-width'))
  const intro = await chat.locator('.inputMessage pre').first().innerText()
  assert.match(intro, /^A new email with privacy-masked sender /)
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
  await inputBar.click()
  await text('Processing history').waitFor()
  await click('Review disclosure (1)')
  await text('Share answer').waitFor()
  assert.doesNotMatch(JSON.stringify(proposerTurns), /4417|Private remainder/)
  await page.locator('.inputTimeline').getByText('Share answer', { exact: true }).click()
  await page.locator('.inputTimeline .stepLabel').filter({ hasText: 'No action needed' }).waitFor()
  await page.locator('.stepReleased').filter({ hasText: 'cabin 4417' }).waitFor()
  await page.locator('.inputTimeline').getByText('Correction attempt').first().waitFor()
  await page.locator('.inputTimeline').getByText('Ask the reader for a specific answer.').first().waitFor()
  await page.locator('.inputTimeline').evaluate((el) => el.scrollIntoView({ block: 'start' }))
  await page.screenshot({ scale: 'css', path: join(dir, 'timeline.png') })
  await click('View Proposer chat')
  await chat.locator('.chatWork > summary').first().click()
  await chat.locator('summary').getByText('no_action_needed', { exact: true }).click()
  await chat.locator('details[open] pre').filter({ hasText: 'Booking noted.' }).waitFor()
  const reflection = chat.locator('.chatWork + .selfReflection').first()
  await reflection.waitFor({ timeout: 45000 })
  assert.equal(await reflection.getAttribute('open'), null)
  await reflection.locator('> summary').click()
  await reflection.getByText('Make the next step clearer.').waitFor()
  await reflection.getByText('edit', { exact: true }).click()
  await reflection.locator('.workTool pre').filter({ hasText: 'Lead with the next action.' }).waitFor()
  await reflection.getByText('Details', { exact: true }).click()
  const editPreview = page.locator('.modal .approvalDiff')
  await editPreview
    .locator('.removal mark')
    .filter({ hasText: /^last$/ })
    .waitFor()
  await editPreview
    .locator('.addition mark')
    .filter({ hasText: /^next$/ })
    .waitFor()
  for (const side of ['above', 'below']) {
    const more = editPreview.getByText('Show more ' + side)
    await more.click()
    await more.click()
    await more.waitFor({ state: 'detached' })
  }
  assert.match(await editPreview.innerText(), /Context line 0[\s\S]*Context line 30/)
  await page.getByRole('dialog').getByLabel('Close', { exact: true }).click()
  await reflection.getByRole('button', { name: 'Reject', exact: true }).click()
  await reflection.getByText('rejected', { exact: true }).waitFor()
  await page.screenshot({ scale: 'css', path: join(dir, 'proposer.png') })
  await chat.getByLabel('Message', { exact: true }).fill('Save the cabin number to cabin.md')
  await chat.getByRole('button', { name: 'Send', exact: true }).click()
  await chat.locator('.decision').filter({ hasText: 'PROJECT.md' }).getByText('Approve').click()
  await chat.locator('.decision').filter({ hasText: 'cabin.md' }).waitFor()
  await page.screenshot({ scale: 'css', path: join(dir, 'command.png') })
  await chat.locator('.decision').getByText('Details').click()
  await page.getByRole('heading', { name: 'Write Tool — cabin.md' }).waitFor()
  await page.locator('.approvalInfo').filter({ hasText: 'Save the requested reminder.' }).waitFor()
  await page.locator('.approvalDiff .addition').filter({ hasText: '+Check cabin 4417' }).waitFor()
  await click('View input')
  await text('View Proposer chat').waitFor()
  await click('View Proposer chat')
  await chat.locator('.decision').getByText('Details').click()
  await click('View chat')
  await chat.locator('.decision').getByText('Approve').click()
  await chat.getByText('Change applied', { exact: true }).waitFor({ state: 'attached' })
  assert.equal(
    readFileSync(join(dir, 'home/workspace/projects/test-project/cabin.md'), 'utf8'),
    'Check cabin 4417'
  )
  await inputBar.click()
  await click('View Proposer chat')
  await chat.getByText('Save the cabin number to cabin.md').waitFor()
  await inputBar.click()
  await text('Processing history').waitFor()
  assert.match(JSON.stringify(lastEmailTurn()), /cabin 4417/)
  assert.doesNotMatch(JSON.stringify(proposerTurns), /Private remainder|Testing versions|First milestone/)
  assert.match(lastEmailTurn()[1].content, /## MEMORY.md[\s\S]*# Test project[\s\S]*A new email/)
  await page.keyboard.press('Escape')
  await nav('Inputs')
  await page.locator('button.input').filter({ hasText: 'No action needed' }).first().waitFor()
  await click('Add input')
  await page.locator('textarea[name=body]').fill('An unclear subject')
  await click('Process input')
  await text('Share answer').waitFor()
  assert.doesNotMatch(JSON.stringify(proposerTurns), /booking needs attention/)
  await page.keyboard.press('Escape')
  await nav('Inbox')
  const sharing = page.locator('.approval').filter({ hasText: 'Summarise the booking.' })
  await sharing.waitFor()
  assert.match(await sharing.innerText(), /share the reader answer with Proposer/)
  assert.doesNotMatch(await sharing.innerText(), /booking needs attention/)
  await page.screenshot({ scale: 'css', path: join(dir, 'inbox-sharing.png') })
  await sharing.getByText('Review').click()
  await reviewDialog.locator('.sharingPreview').filter({ hasText: 'A booking needs attention.' }).waitFor()
  assert.equal(await reviewDialog.locator('.inputTimeline').count(), 0)
  await page.screenshot({ scale: 'css', path: join(dir, 'share-review.png') })
  await reviewDialog.getByText('View chat').click()
  await chat.getByText('Share answer').waitFor()
  await nav('Inbox')
  await sharing.click()
  await reviewDialog.getByText('View input').click()
  await text('Processing history').waitFor()
  await page.keyboard.press('Escape')
  await sharing.click()
  await reviewDialog.getByText('Approve').click()
  await sharing.waitFor({ state: 'hidden' })
  await nav('Inputs')
  await page.locator('button.input').filter({ hasText: 'Email received' }).first().click()
  await page.locator('.stepReleased').filter({ hasText: 'A booking needs attention.' }).waitFor()
  await page.locator('.inputTimeline .stepLabel').filter({ hasText: 'No action needed' }).waitFor()
  assert.match(JSON.stringify(lastEmailTurn()), /booking needs attention/)
  await page.keyboard.press('Escape')
  await nav('Inputs')
  await click('Add input')
  await page.locator('textarea[name=body]').fill('Please prepare a private reply')
  await click('Process input')
  await page.locator('.mailOverview pre').filter({ hasText: 'Owner-only draft canary' }).waitFor()
  await page.keyboard.press('Escape')
  await page.locator('button.input').filter({ hasText: 'Email draft' }).first().click()
  await text('Email draft · owner only · unsent').waitFor()
  assert.doesNotMatch(JSON.stringify(proposerTurns), /Owner-only draft canary/)
  await page.keyboard.press('Escape')
  await nav('Scheduled')
  await click('New job')
  await page.getByLabel('Scheduled task title').fill('Check the run history')
  await page.getByLabel('Task time').fill('00:00')
  await page.locator('.scheduleDialog').getByText('Save', { exact: true }).click()
  const card = page.locator('.scheduleCard').filter({ hasText: 'Check the run history' })
  await card.getByText('View Schedule chat').click({ timeout: 12000 })
  await temporary.filter({ hasText: 'Schedule chat' }).waitFor()
  await inputBar.click()
  await page.keyboard.press('Escape')
  await nav('Scheduled')
  await card.getByText(/Run #\d+/).click()
  await text('Processing history').waitFor()
  await page.keyboard.press('Escape')
  await nav('Inbox')
  await page.locator('.approval').filter({ hasText: 'Morning briefing' }).click()
  await click('Approve')
  const briefing = page.locator('.briefing').first()
  await briefing.waitFor()
  assert.equal(await briefing.locator('img').count(), 0)
  await text('<img src=x onerror=alert(1)>').waitFor()
  await briefing.getByText(/^Unread notification ·/).waitFor()
  assert.equal(await briefing.getByRole('button', { name: /mark as read/i }).count(), 0)
  assert.equal(await page.getByText('Scheduled messages', { exact: false }).count(), 0)
  await nav('Overview')
  assert.equal(await page.locator('.briefing').count(), 0)
  await nav('Inbox')
  await click('View source chat')
  await temporary.filter({ hasText: 'Schedule chat' }).waitFor()
  await inputBar.click()
  await page.getByRole('dialog').getByLabel('Close', { exact: true }).click()
  await nav('Inbox')
  await briefing.getByText('Dismiss', { exact: true }).click()
  await briefing.waitFor({ state: 'detached' })
  drawTile = true
  await nav('Scheduled')
  await click('New job')
  await page.getByLabel('Scheduled task title').fill('Draw a chart')
  await page.getByLabel('Task time').fill('00:00')
  await page.locator('.scheduleDialog').getByText('Save', { exact: true }).click()
  await nav('Inbox')
  await page.locator('.approval').filter({ hasText: 'Task chart' }).click({ timeout: 15000 })
  await click('Approve')
  await page.getByRole('dialog').waitFor({ state: 'detached' })
  assert.equal(await page.locator('.briefing .displayBar').count(), 0)
  await nav('Overview')
  await page.locator('.widgetTile .displayBar').filter({ hasText: 'Tasks' }).waitFor()
  await text('Today totals').waitFor()
  await page.locator('.widgetTabs').getByText('Tomorrow').click()
  await text('Tomorrow totals').waitFor()
  assert.equal(await page.locator('.widgetTile').evaluate((v) => v.style.gridRow), 'span 2')
  assert.equal(await page.locator('.briefing img').count(), 0)
  await click('Dismiss')
  await page.locator('.briefing').waitFor({ state: 'detached' })
  await nav('Settings')
  await page.locator('.settingsNav').getByText('File / Folder Watcher', { exact: true }).click()
  await page.locator('.settingsContent button.row.pref').filter({ hasText: watched }).click()
  reviewingInvoice = true
  writeFileSync(join(watched, 'invoice.txt'), 'Updated synthetic invoice')
  await click('Check now')
  await nav('Inbox')
  const watchedRequest = page
    .locator('.approval')
    .filter({ hasText: 'Edit to ' })
    .filter({ hasText: 'invoice.txt' })
  await watchedRequest.waitFor({ timeout: 15000 })
  assert.match(await watchedRequest.innerText(), /What changed in the invoice/)
  await watchedRequest.screenshot({ scale: 'css', path: join(dir, 'watched-row.png') })
  await watchedRequest.getByText('Review').click()
  await reviewDialog.getByRole('heading', { name: 'Share reader answer — invoice.txt' }).waitFor()
  await reviewDialog.locator('.sharingPreview').waitFor()
  await reviewDialog.screenshot({ scale: 'css', path: join(dir, 'watched-review.png') })
  await reviewDialog.getByRole('button', { name: 'Reject', exact: true }).click()
  await watchedRequest.waitFor({ state: 'hidden' })
  assert.equal(readFileSync(join(watched, 'invoice.txt'), 'utf8'), 'Updated synthetic invoice')
  await nav('Chat')
  const sidebarChats = page.locator('.threads button')
  for (let i = 1; i <= 7; i++) {
    await page.getByLabel('New chat', { exact: true }).press('Enter')
    await sidebarChats.first().filter({ hasText: 'New chat' }).waitFor()
    await composer.fill('Sidebar chat ' + i)
    await click('Send')
    await sidebarChats
      .first()
      .filter({ hasText: 'Sidebar chat ' + i })
      .waitFor()
  }
  assert.equal(await sidebarChats.count(), 6)
  const checkMenuScroll = async () => {
    const overflow = await page
      .locator('aside, .threadList, .threads')
      .evaluateAll((nodes) => nodes.map((node) => getComputedStyle(node).overflowY))
    assert.deepEqual(overflow, ['auto', 'visible', 'visible'])
  }
  await checkMenuScroll()
  await click('Show more chats')
  await checkMenuScroll()
  await sidebarChats.filter({ hasText: 'Sidebar chat 1' }).click()
  await click('Show fewer chats')
  await sidebarChats.first().filter({ hasText: 'Sidebar chat 1' }).waitFor()
  await composer.fill('Revisit')
  await click('Send')
  await sidebarChats.nth(6).waitFor({ state: 'detached' })
  assert.match(await sidebarChats.first().innerText(), /Sidebar chat 1/)
  console.log('Desktop workflows passed')
} finally {
  server.close()
  await app.close()
}
