import { spawn } from 'node:child_process'
import { randomBytes } from 'node:crypto'
import { existsSync, readFileSync, writeFileSync, renameSync } from 'node:fs'
import { join } from 'node:path'
import { createInterface } from 'node:readline'
import { phoneRequest, phoneUpdates } from '../src/phone.js'

function startPhone(
  binary,
  root,
  phones,
  live,
  refresh,
  safeStorage,
  stopped,
  readyId,
  expanded,
  reviewers,
  originals
) {
  let active = true
  const file = join(root, 'phone-key.bin')
  if (!existsSync(file))
    writeFileSync(file, safeStorage.encryptString(randomBytes(32).toString('hex')), {
      flag: 'wx',
      mode: 0o600
    })
  const seed = safeStorage.decryptString(readFileSync(file))
  const child = spawn(binary, phones, {
    stdio: ['pipe', 'pipe', 'inherit']
  })
  child.on('error', () => console.error('Unable to launch Iroh'))
  child.stdin.on('error', () => child.pid && child.kill())
  let previous
  function publish() {
    try {
      const summary = JSON.stringify(phoneUpdates(live.app, expanded))
      if (summary !== previous) child.stdin.write('!' + summary + '\n')
      previous = summary
    } catch {
      // A temporary workspace read failure must not look like an empty task list.
    }
  }
  const timer = setInterval(publish, 10000)
  child.on('close', () => {
    clearInterval(timer)
    if (active) stopped()
  })
  child.stdin.write(seed + '\n')
  let ready = false
  createInterface({ input: child.stdout }).on('line', async (line) => {
    if (!active) return
    if (!ready) {
      ready = true
      publish()
      readyId(line)
      return
    }
    let response
    try {
      // The sidecar prefixes the authenticated transport peer, outside the client's JSON.
      const [peer, payload] = line.split(' ')
      if (!phones.includes(peer)) throw Error()
      const input = JSON.parse(Buffer.from(payload, 'hex').toString())
      response = JSON.stringify(
        await phoneRequest(live, input, expanded, reviewers.includes(peer), originals.includes(peer))
      )
      if (Buffer.byteLength(response) > 4194304) throw Error()
      if (
        [
          'send',
          'steer',
          'queue',
          'moveQueued',
          'cancelQueued',
          'new',
          'readMessage',
          'dismissMessage',
          'dismissTile',
          'decide'
        ].includes(input.op)
      ) {
        refresh()
        publish()
      }
    } catch {
      response = JSON.stringify({ error: 'Request failed. Refresh the workspace on your Mac.' })
    }
    if (active) child.stdin.write(response + '\n')
  })
  return () => {
    active = false
    clearInterval(timer)
    if (child.pid) child.kill()
  }
}

// Keep authority outside the model-editable workspace. Bind the encrypted list
// to its workspace so copying a sample file cannot enable personal access.
export class Devices {
  constructor(binary, root, sample, live, refresh, codec, session, launch = startPhone) {
    this.scope = sample ? 'sample' : 'personal'
    this.file = join(root, 'devices-' + this.scope + '.bin')
    this.codec = codec
    this.refresh = refresh
    this.binary = binary
    this.session = session
    this.start = (phones, ready) =>
      launch(
        binary,
        root,
        phones,
        live,
        refresh,
        codec,
        () => {
          this.mac = null
          this.error = 'Phone connection stopped. Retry to reconnect.'
          refresh()
        },
        ready,
        this.expanded,
        this.reviewers,
        this.originals
      )
    this.expanded = true
    this.reviewers = []
    this.originals = []
    this.ids = []
    if (session !== undefined) {
      if (!/^[a-f0-9]{64}$/.test(session)) throw Error('Supply the phone ID shown in Proposer for Android')
      this.ids = [session]
    } else if (existsSync(this.file)) {
      try {
        const record = JSON.parse(codec.decryptString(readFileSync(this.file)))
        if (
          record.scope !== this.scope ||
          !Array.isArray(record.ids) ||
          !record.ids.every((id) => /^[a-f0-9]{64}$/.test(id))
        )
          throw Error()
        this.ids = record.ids
        this.expanded = !record.ids.length || record.expanded === true
        if (this.expanded && Array.isArray(record.reviewers))
          this.reviewers = record.ids.filter((id) => record.reviewers.includes(id))
        if (this.expanded && Array.isArray(record.originals))
          this.originals = record.ids.filter((id) => record.originals.includes(id))
      } catch {
        this.error = 'Cannot unlock paired devices. Check your Mac keychain and reopen Proposer.'
        this.locked = true
      }
    }
    if (this.ids.length) this.restart()
  }

  snapshot() {
    return {
      ids: this.ids,
      expanded: this.expanded,
      reviewers: this.reviewers,
      originals: this.originals,
      mac: this.mac,
      error: this.error,
      session: !!this.session,
      locked: this.locked,
      qr: this.pair?.qr,
      candidate: this.pair?.candidate,
      pairing: !!this.pair
    }
  }

  restart() {
    this.stop?.()
    this.mac = null
    this.error = null
    if (!this.ids.length) return
    try {
      this.stop = this.start(this.ids, (id) => {
        this.mac = id
        if (this.session) console.log('Mac ID', id)
        if (this.pair?.approved) {
          this.pair.child.stdin.end(id + '\n')
          clearTimeout(this.pair.timer)
          this.pair = null
        }
        this.refresh()
      })
    } catch {
      this.error = 'Cannot start phone access. Check your Mac keychain.'
    }
  }

  cancel() {
    if (!this.pair) return
    clearTimeout(this.pair.timer)
    if (this.pair.child.pid) this.pair.child.kill()
    this.pair = null
  }

  close() {
    this.cancel()
    this.stop?.()
  }

  command({ action, id, sample }) {
    if (this.locked || this.session || sample !== (this.scope === 'sample'))
      throw Error('Open Devices in the active desktop workspace')
    if (action === 'cancel') return this.cancel()
    if (action === 'retry') return this.restart()
    if (action === 'begin') {
      this.cancel()
      const child = spawn(this.binary, ['--pair'], { stdio: ['pipe', 'pipe', 'inherit'] })
      const token = randomBytes(24).toString('hex')
      const pair = (this.pair = { child })
      this.error = null
      const expire = () => {
        if (this.pair !== pair) return
        this.cancel()
        this.error = 'Pairing ended. Select Add device to try again.'
        this.refresh()
      }
      child.on('error', expire)
      child.stdin.on('error', expire)
      child.on('close', expire)
      pair.timer = setTimeout(expire, 90000)
      child.stdin.write(token + '\n')
      createInterface({ input: child.stdout }).on('line', (line) => {
        if (this.pair !== pair || !/^[a-f0-9]{64}$/.test(line)) return
        if (!pair.qr) pair.qr = 'proposer:1:' + line + ':' + token
        else pair.candidate = line
        this.refresh()
      })
      return
    }
    let ids
    let reviewers = this.reviewers
    let originals = this.originals
    if (action === 'approve' && id && id === this.pair?.candidate) {
      ids = [...new Set([...this.ids, id])]
    } else if (action === 'remove' && this.ids.includes(id)) {
      this.cancel()
      ids = this.ids.filter((item) => item !== id)
    } else if (
      ['enableReview', 'disableReview', 'enableOriginals', 'disableOriginals'].includes(action) &&
      this.expanded &&
      this.ids.includes(id) &&
      !this.pair
    ) {
      ids = this.ids
      if (action.endsWith('Originals')) {
        originals = originals.filter((peer) => peer !== id)
        if (action === 'enableOriginals') originals.push(id)
      } else {
        reviewers = reviewers.filter((peer) => peer !== id)
        if (action === 'enableReview') reviewers.push(id)
      }
    } else if (action === 'expand' && !this.expanded && !this.pair) {
      ids = this.ids
    } else throw Error('Device request expired')
    const expanded = this.expanded || !ids.length || action === 'expand'
    reviewers = reviewers.filter((peer) => ids.includes(peer))
    originals = originals.filter((peer) => ids.includes(peer))
    const tmp = this.file + '.' + randomBytes(12).toString('hex')
    writeFileSync(
      tmp,
      this.codec.encryptString(JSON.stringify({ scope: this.scope, ids, expanded, reviewers, originals })),
      {
        flag: 'wx',
        mode: 0o600
      }
    )
    renameSync(tmp, this.file)
    this.originals = originals
    this.reviewers = reviewers
    this.expanded = expanded
    this.ids = ids
    if (this.pair) this.pair.approved = true
    this.restart()
  }
}
