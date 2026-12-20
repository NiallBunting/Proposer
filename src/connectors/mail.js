import { ImapFlow } from 'imapflow'
import { simpleParser } from 'mailparser'
import { createTransport } from 'nodemailer'

function imapClient(c, password, Client, socketTimeout) {
  const client = new Client({
    host: c.host,
    port: c.port,
    secure: true,
    auth: { user: c.user, pass: password },
    logger: false,
    disableAutoIdle: true,
    connectionTimeout: 15000,
    greetingTimeout: 10000,
    socketTimeout
  })
  client.on('error', () => {})
  return client
}

export async function mailbox(c, password, cursor, latest = false, Client = ImapFlow, backfill = 0) {
  const client = imapClient(c, password, Client, 30000)
  try {
    await client.connect()
    const box = await client.mailboxOpen(c.mailbox, { readOnly: true })
    const validity = String(box.uidValidity)
    if (!box.uidNext || !box.uidValidity) throw Error('Missing IMAP cursor')
    const last = box.uidNext - 1
    const records = []
    let at = cursor?.validity === validity ? cursor.last : last
    let uids
    if (backfill) {
      // Historical import: the newest N messages. Re-imports deduplicate on event origin.
      uids = box.exists
        ? (await client.search({ uid: Math.max(1, last - backfill + 1) + ':*' }, { uid: true }))
            .filter((uid) => uid <= last)
            .sort((a, b) => a - b)
        : []
    } else if ((latest && box.exists) || at < last) {
      uids = latest
        ? [(await client.fetchOne(String(box.exists), { uid: true })).uid]
        : (await client.search({ uid: at + 1 + ':*' }, { uid: true }))
            .filter((uid) => uid > at && uid <= last)
            .sort((a, b) => a - b)
            .slice(0, 20)
    }
    for (const uid of uids ?? []) {
      const item = await client.fetchOne(
        String(uid),
        { uid: true, source: { maxLength: 524288 } },
        { uid: true }
      )
      if (!item?.source) throw Error('Message unavailable')
      const parsed = await simpleParser(item.source, {
        skipImageLinks: true,
        skipTextToHtml: true,
        maxHtmlLengthToParse: 524288
      })
      const from = parsed.from?.value[0]?.address || ''
      records.push({
        key: validity + '/' + uid,
        from,
        // Display fields for the owner's view. The text stays in quarantine, never in events.
        to: (parsed.to?.value || [])
          .map((v) => v?.address || '')
          .filter(Boolean)
          .join(', '),
        subject: parsed.subject || '',
        date: parsed.date instanceof Date ? parsed.date.toISOString() : parsed.date || '',
        body: [parsed.subject, parsed.text].filter(Boolean).join('\n').slice(0, 65536),
        change: 'received'
      })
      at = uid
    }
    const highWater = { validity, last: Math.max(at, last) }
    return { cursor: latest ? cursor : backfill ? highWater : { validity, last: at }, records }
  } finally {
    client.close()
  }
}

// Holds one IMAP connection open with IDLE and reports pushes. The caller debounce-syncs;
// polling stays the correctness baseline. Reconnects with backoff while not aborted.
export async function mailboxIdle(c, password, onUpdate, signal, Client = ImapFlow) {
  let backoff = 1000
  while (!signal.aborted) {
    const client = imapClient(c, password, Client, 0)
    const push = () => onUpdate()
    const abort = () => client.logout().catch(() => {})
    client.on('exists', push)
    signal.addEventListener('abort', abort, { once: true })
    try {
      await client.connect()
      await client.mailboxOpen(c.mailbox, { readOnly: true })
      backoff = 1000
      while (!signal.aborted && client.usable) await client.idle({ whenFree: true })
    } catch {
      if (signal.aborted) break
    } finally {
      signal.removeEventListener('abort', abort)
      client.off('exists', push)
      await client.logout().catch(() => {})
    }
    if (signal.aborted) break
    await new Promise((r) => setTimeout(r, backoff))
    backoff = Math.min(backoff * 2, 60000)
  }
}

export async function sendMail(c, secret, call, uid) {
  const transport = createTransport({
    host: c.smtp,
    port: c.smtpPort,
    secure: c.smtpPort !== 587,
    requireTLS: true,
    auth: { user: c.user, pass: secret },
    disableFileAccess: true,
    disableUrlAccess: true,
    connectionTimeout: 15000,
    socketTimeout: 25000
  })
  await transport.sendMail({
    from: c.from,
    to: call.to,
    subject: call.title,
    text: call.body,
    messageId: '<' + uid + '@proposer.local>'
  })
}
