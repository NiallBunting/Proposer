// Loopback-only test servers. Nothing is delivered or relayed off this machine.
import { createServer } from 'node:http'
import tls from 'node:tls'
import { execFileSync } from 'node:child_process'
import { join } from 'node:path'
import { tmpdir } from 'node:os'
import { mkdtempSync, readFileSync, rmSync } from 'node:fs'
import assert from 'node:assert/strict'
import { calendar, deliver, complete, proposerTurn, jevBatch, mailbox, poll } from '../src/connectors.js'

const root = mkdtempSync(join(tmpdir(), 'protocols-'))
const servers = []
async function listen(s) {
  servers.push(s)
  await new Promise((resolve, reject) => s.once('error', reject).listen(0, '127.0.0.1', resolve))
  return s.address().port
}
try {
  let put,
    etag = 'first',
    feedRev = 'one'
  const port = await listen(
    createServer(async (req, res) => {
      let data = ''
      for await (const chunk of req) data += chunk.toString()
      if (req.method === 'PUT') {
        put = { path: req.url, data, headers: req.headers }
        res.writeHead(201).end()
      } else if (req.method === 'REPORT') {
        res.writeHead(207, { 'content-type': 'application/xml' })
          .end(`<d:multistatus xmlns:d="DAV:" xmlns:c="urn:ietf:params:xml:ns:caldav">
      <d:response><d:href>/test/a.ics</d:href><d:propstat><d:prop><d:getetag>"${etag}"</d:getetag>
      <c:calendar-data>BEGIN:VCALENDAR
BEGIN:VEVENT
DTSTART:20270102T120000Z
SUMMARY:Private appointment
END:VEVENT
END:VCALENDAR</c:calendar-data></d:prop><d:status>HTTP/1.1 200 OK</d:status></d:propstat></d:response></d:multistatus>`)
      } else if (req.url === '/v1/systemone') {
        const request = JSON.parse(data)
        assert.equal(req.headers.authorization, 'Bearer test')
        assert.equal(request.model, 'jev-latest')
        if (request.questions.q0) {
          assert.deepEqual(Object.keys(request.questions), ['q0', 'q1'])
          assert.deepEqual(request.state, { context: 'Accounts', untrusted: 'Synthetic invoice' })
          return res.end(JSON.stringify({ answers: { q0: { choice: 'true' }, q1: { choice: 'GBP' } } }))
        }
        assert.equal(request.questions.decision.type, 'choice')
        assert.deepEqual(Object.keys(request.questions.decision.criteria), ['review', 'skip'])
        assert.equal(request.state.context, 'Connection test')
        res.end(
          JSON.stringify({ answers: { decision: { type: 'choice', choice: 'review', confidence: 0.8 } } })
        )
      } else if (req.url === '/v1/chat/completions' && JSON.parse(data).model === 'local') {
        const request = JSON.parse(data)
        if (request.tools) {
          assert.equal(request.tool_choice, 'required')
          assert.equal(request.parallel_tool_calls, true)
          if (request.messages[0].content === 'no_action_needed') {
            assert.deepEqual(request.messages.pop(), { role: 'user', content: 'Include state.' })
            assert.doesNotMatch(JSON.stringify(request.messages), /Include state/)
          }
          const [assistant, result] = request.messages.slice(-2)
          assert.equal(result.role, 'tool')
          assert.equal(result.tool_call_id, assistant.tool_calls[0].id)
          assert.deepEqual(JSON.parse(result.content), [5])
          const fn = {
            type: 'function',
            id: 'one',
            function: { name: request.messages[0].content, arguments: '{"reason":"Finished"}' }
          }
          if (fn.function.name === 'broken') fn.function = { name: 'no_action_needed', arguments: '{broken' }
          if (fn.function.name === 'duplicate')
            fn.function = { name: 'no_action_needed', arguments: '{"reason":"first","reason":"second"}' }
          const calls = {
            plain: [],
            multiple: [fn, fn],
            capture_observation: [
              fn,
              { ...fn, id: 'two', function: { ...fn.function, name: 'create_task' } }
            ],
            batch: [
              {
                type: 'function',
                id: 'one',
                function: { name: 'capture_observation', arguments: '{"reason":"Finished"}' }
              },
              {
                type: 'function',
                id: 'two',
                function: { name: 'create_task', arguments: '{"reason":"Finished"}' }
              }
            ]
          }[fn.function.name] ?? [fn]
          return res.end(
            JSON.stringify({ choices: [{ message: { content: '{"next":"propose"}', tool_calls: calls } }] })
          )
        }
        res.end(JSON.stringify({ choices: [{ message: { content: 'review', tool_calls: [] } }] }))
      } else if (req.method === 'GET' && req.url === '/feed.ics') {
        res
          .writeHead(200, { 'content-type': 'text/calendar; charset=utf-8' })
          .end(
            `BEGIN:VCALENDAR\r\nVERSION:2.0\r\nBEGIN:VEVENT\r\nUID:team\r\nDTSTART;TZID=Europe/London:20261226T090000\r\nRRULE:FREQ=WEEKLY\r\nSUMMARY:Team sync ${feedRev}\r\nDESCRIPTION:first\r\n  line two\r\nEND:VEVENT\r\nBEGIN:VEVENT\r\nUID:fixed\r\nDTSTART;VALUE=DATE:20270103\r\nSUMMARY:Fixed meeting\r\nEND:VEVENT\r\nEND:VCALENDAR\r\n`
          )
      } else res.writeHead(404).end()
    })
  )
  const url = 'http://127.0.0.1:' + port
  const cal = { type: 'calendar', url: url + '/test', user: 'local' }
  const first = await calendar(cal, 'test')
  assert.equal(first.records.length, 0)
  etag = 'second'
  const next = await calendar(cal, 'test', first.cursor)
  assert.match(next.records[0].body, /Private appointment/)
  await deliver(
    cal,
    'test',
    root,
    {
      tool: 'calendar.create',
      title: 'Meeting, café; こんにちは',
      start: '2027-01-02T13:00:00.000Z',
      end: '2027-01-02T14:00:00.000Z'
    },
    'local'
  )
  assert.equal(put.path, '/test/local.ics')
  assert.equal(put.headers['if-none-match'], '*')
  assert.ok(put.data.includes('DTSTART:20270102T130000Z\r\n'))
  assert.ok(put.data.includes('SUMMARY:Meeting\\, café\\; こんにちは'))
  const feed = { type: 'calendar', kind: 'ical', url: url + '/feed.ics' }
  const query = { tool: 'calendar.query', start: '2027-01-02', end: '2027-01-03', timeZone: 'Europe/London' }
  for (const [connection, title] of [
    [cal, 'Private appointment'],
    [feed, 'Team sync']
  ]) {
    const agenda = JSON.parse(await deliver(connection, 'test', '', query, 'unused'))
    assert.equal(agenda.events.length, 1)
    assert.ok(agenda.events[0].title.startsWith(title))
  }
  const baseline = await calendar(feed, '')
  assert.equal(baseline.records.length, 0)
  assert.equal((await calendar(feed, '', baseline.cursor)).records.length, 0)
  feedRev = 'two'
  const changed = await calendar(feed, '', baseline.cursor)
  assert.equal(changed.records.length, 1)
  assert.equal(changed.records[0].change, 'changed')
  assert.match(changed.records[0].body, /Team sync two/)
  assert.match(changed.records[0].body, /DESCRIPTION:first line two/)
  await assert.rejects(
    deliver(
      { ...feed, enabled: true },
      '',
      root,
      {
        tool: 'calendar.create',
        title: 'Meeting',
        start: '2027-01-02T13:00:00.000Z',
        end: '2027-01-02T14:00:00.000Z'
      },
      'x'
    ),
    /read-only/
  )
  assert.equal(await complete({ url: url + '/v1', model: 'local' }, '', 'test', 'review'), 'review')
  const turn = (system) =>
    proposerTurn(
      { url: url + '/v1', model: 'local' },
      '',
      system,
      {
        proposalLimit: system === 'capture_observation' ? 2 : 1,
        readerValidationError: system === 'no_action_needed' ? 'Include state.' : undefined,
        markdown: {},
        input: 'Test',
        history: [[{ answer: 5 }]],
        calls: [{ name: 'safetype', args: {} }]
      },
      ['no_action_needed', 'capture_observation', 'create_task'].map((name) => ({
        type: 'function',
        function: { name }
      }))
    )
  assert.deepEqual(
    (await turn('capture_observation')).map((call) => call.name),
    ['capture_observation', 'create_task']
  )
  // Parallel calls are available regardless of the proposal limit.
  assert.deepEqual(
    (await turn('batch')).map((call) => call.name),
    ['capture_observation', 'create_task']
  )
  await assert.rejects(turn('plain'), /offered tool_calls format/)
  for (const bad of ['multiple', 'email_send']) await assert.rejects(turn(bad), /currently offered function/)
  await assert.rejects(turn('duplicate'), /Malformed tool arguments/)
  await assert.rejects(turn('broken'), (error) => {
    assert.equal(error.name, 'SyntaxError')
    assert.match(error.cause.message, /Malformed JSON/)
    assert.doesNotMatch(error.cause.message, /broken/)
    assert.deepEqual(error.reviewCalls, [{ name: 'no_action_needed', args: '{broken' }])
    return true
  })
  assert.deepEqual(await turn('no_action_needed'), { name: 'no_action_needed', args: { reason: 'Finished' } })
  for (const base of [url, url + '/v1/'])
    await poll({ type: 'model', provider: 'jev', url: base, model: 'jev-latest' }, 'test')
  const batch = await jevBatch(
    { url, model: 'jev-latest' },
    'test',
    { context: 'Accounts', untrusted: 'Synthetic invoice' },
    {
      q0: { type: 'choice', criteria: { true: 'Yes', false: 'No' } },
      q1: { type: 'choice', criteria: { GBP: 'Pounds', USD: 'Dollars' } }
    }
  )
  assert.deepEqual(batch, { q0: { choice: 'true' }, q1: { choice: 'GBP' } })
  console.log('CalDAV REPORT, iCal feed GET, create-only PUT, model chat and Jev System One passed')
  const key = join(root, 'key.pem'),
    cert = join(root, 'cert.pem')
  execFileSync(
    'openssl',
    [
      'req',
      '-x509',
      '-newkey',
      'rsa:2048',
      '-nodes',
      '-days',
      '1',
      '-keyout',
      key,
      '-out',
      cert,
      '-subj',
      '/CN=localhost',
      '-addext',
      'subjectAltName=IP:127.0.0.1,DNS:localhost'
    ],
    { stdio: 'ignore' }
  )
  const options = { key: readFileSync(key), cert: readFileSync(cert) }
  tls.setDefaultCACertificates([options.cert.toString()])
  const mail = {
    type: 'mail',
    host: '127.0.0.1',
    smtp: '127.0.0.1',
    user: 'test',
    mailbox: 'INBOX',
    from: 'local@example.test'
  }
  let sent = '',
    examine = false
  function server(start, handler) {
    return tls.createServer(options, (s) => {
      s.on('error', () => {})
      const send = (text) => s.write(text + '\r\n')
      send(start)
      let buffer = ''
      s.on('data', (d) => {
        buffer += d.toString()
        while (buffer.includes('\r\n')) {
          const i = buffer.indexOf('\r\n'),
            line = buffer.slice(0, i)
          buffer = buffer.slice(i + 2)
          handler(line, send)
        }
      })
    })
  }
  let mode = false
  mail.smtpPort = await listen(
    server('220 local SMTP', (line, send) => {
      if (mode && line !== '.') {
        sent += line + '\n'
        return
      }
      if (line.startsWith('EHLO')) return send('250-local\r\n250 AUTH PLAIN')
      if (line.startsWith('AUTH')) return send('235 Accepted')
      if (line === 'DATA') {
        mode = true
        return send('354 Continue')
      }
      mode = false
      send('250 OK')
    })
  )
  await deliver(
    mail,
    'test',
    root,
    { tool: 'email.send', to: 'sink@example.test', title: 'Example', body: 'Local test' },
    'test'
  )
  assert.match(sent, /Local test/)
  console.log('SMTP over TLS passed')
  const message = 'From: Test <sender@example.test>\r\nSubject: Report\r\n\r\nPlease review.'
  mail.port = await listen(
    server('* OK local IMAP', (line, send) => {
      const [tag, command] = line.split(' ')
      if (command === 'CAPABILITY') send('* CAPABILITY IMAP4rev1')
      if (command === 'NAMESPACE') send('* NAMESPACE (("" "/")) NIL NIL')
      if (command === 'LIST') send('* LIST (\\HasNoChildren) "/" "INBOX"')
      if (command === 'EXAMINE') {
        examine = true
        send('* 1 EXISTS\r\n* OK [UIDVALIDITY 77] Current\r\n* OK [UIDNEXT 3] Next')
      }
      if (line.includes('UID SEARCH')) send('* SEARCH 2')
      if (line.includes('UID FETCH'))
        send('* 1 FETCH (UID 2 BODY[]<0> {' + Buffer.byteLength(message) + '}\r\n' + message + ')')
      send(tag + ' OK done')
    })
  )
  const incoming = await mailbox(mail, 'test', { validity: '77', last: 1 })
  assert.ok(examine)
  assert.equal(incoming.records[0].from, 'sender@example.test')
  assert.equal(incoming.cursor.last, 2)
  console.log('Read-only IMAP over TLS passed')
} finally {
  for (const s of servers) s.close()
  rmSync(root, { recursive: true, force: true })
}
