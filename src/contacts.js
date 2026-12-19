import { metadata } from './mail.js'

function parse(value) {
  if (typeof value !== 'string') return
  const parts = value.split('@')
  const domain = parts.pop().toLowerCase()
  const local = parts[0]
  if (
    value.length > 254 ||
    parts.length > 1 ||
    !domain.split('.').every((label) => /^[a-z0-9](?:[a-z0-9-]{0,61}[a-z0-9])?$/.test(label)) ||
    (local !== undefined && (!/^[a-zA-Z0-9_+-]+(?:\.[a-zA-Z0-9_+-]+)*$/.test(local) || local.length > 64))
  )
    return
  return { domain, local, address: local && local + '@' + domain }
}

// Role usernames identify a function, not a person, so Proposer always sees them.
// The domain stays masked until the owner allows the domain itself.
export const roleUsernames = Object.freeze(
  new Set([
    'admin',
    'abuse',
    'accounts',
    'alerts',
    'billing',
    'contact',
    'contacts',
    'do-not-reply',
    'donotreply',
    'feedback',
    'hello',
    'help',
    'helpdesk',
    'info',
    'legal',
    'mail',
    'marketing',
    'news',
    'no-reply',
    'noreply',
    'notifications',
    'office',
    'postmaster',
    'privacy',
    'sales',
    'security',
    'service',
    'support',
    'team',
    'updates',
    'webmaster'
  ])
)
export function isRoleAddress(value) {
  const contact = parse(value)
  return !!contact?.local && roleUsernames.has(contact.local.toLowerCase())
}

function allowed(bus, value) {
  return bus.one('SELECT 1 FROM contacts WHERE value=?', value)
}
// "*@example.com" admits every username at the domain.
const wildcard = (domain) => '*@' + domain
function wildcardAllowed(bus, domain) {
  return !!domain && !!bus.one('SELECT 1 FROM contacts WHERE value=?', wildcard(domain))
}

// Keep the original pseudonym in the event. Resolve permission at each model turn.
// An exact address or wildcard reveals it in full. An allowed domain reveals only the
// domain, other usernames there as codes. A whitelisted role username is visible with
// its domain masked: username@<domain code>.
export function visibleSender(bus, from) {
  const contact = parse(from)
  if (!contact?.address) return
  const { address, domain, local } = contact
  if (allowed(bus, address) || wildcardAllowed(bus, domain)) return address
  const role = roleUsernames.has(local?.toLowerCase())
  if (!role && !allowed(bus, domain)) return
  const { sender } = metadata(bus.one('SELECT key FROM secrets').key, {
    id: 'contact',
    from: address,
    body: ''
  })
  const [localTag, domainTag] = sender.split('@')
  if (allowed(bus, domain)) return (role ? local : localTag) + '@' + domain
  return local + '@' + domainTag
}

// Stable, non-revealing pseudonym for senders the owner has not shared. The username and
// domain appear as HMAC codes, so the model can correlate a sender across inputs without
// learning the address. Mirrors the pseudonym stored in the event metadata.
export function senderAlias(bus, from) {
  const contact = parse(from)
  if (!contact?.address) return 'hidden@hidden'
  return metadata(bus.one('SELECT key FROM secrets').key, {
    id: 'contact',
    from: contact.address,
    body: ''
  }).sender
}

// Everyone prompts: personal senders about their address and domain, role
// usernames about the domain, which the owner may want to unmask later.
export function requestContact(bus, event, from) {
  const contact = parse(from)
  if (
    !contact?.address ||
    allowed(bus, contact.address) ||
    allowed(bus, contact.domain) ||
    wildcardAllowed(bus, contact.domain)
  )
    return
  bus.expireApprovals()
  bus.run(
    'INSERT OR IGNORE INTO contact_requests(event,address,domain) VALUES(?,?,?)',
    event,
    contact.address,
    contact.domain
  )
}

export function contactSettings(bus) {
  return {
    contacts: bus.all('SELECT value FROM contacts ORDER BY value COLLATE NOCASE').map((row) => row.value),
    contactRequests: bus.all('SELECT event FROM contact_requests ORDER BY event DESC'),
    roleUsernames: [...roleUsernames]
  }
}

export function updateContact(bus, { action, value, event }) {
  bus.expireApprovals()
  bus.transaction(() => {
    const add = (entry) => {
      bus.run('INSERT OR IGNORE INTO contacts VALUES(?)', entry)
      // A wildcard covers the domain's pending requests, like a domain grant does.
      const domain = entry.startsWith('*@') ? entry.slice(2) : entry
      bus.run('DELETE FROM contact_requests WHERE address=? OR domain=?', domain, domain)
    }
    if (action === 'add' || action === 'remove') {
      const raw = typeof value === 'string' ? value.trim() : ''
      const parsed = parse(raw.startsWith('*@') ? raw.slice(2) : raw)
      if (!parsed?.domain) throw Error('Enter an email address, a domain such as example.com or *@domain')
      const entry = raw.startsWith('*@') ? wildcard(parsed.domain) : parsed.address || parsed.domain
      if (action === 'add') add(entry)
      else bus.run('DELETE FROM contacts WHERE value=?', entry)
      return
    }
    // Personal senders get two grants: this address plus its domain, or every
    // username. A role username is already visible, so its request offers the
    // domain alone or every username. An exact address on its own is still
    // available under Settings → Email.
    const request = bus.one('SELECT address,domain FROM contact_requests WHERE event=?', event)
    if (!request || !['both', 'all', 'domain', 'decline'].includes(action))
      throw Error('Contact request unavailable')
    if (action === 'domain' && !isRoleAddress(request.address)) throw Error('Contact request unavailable')
    if (action === 'both') {
      add(request.address)
      add(request.domain)
    }
    if (action === 'all') add(wildcard(request.domain))
    if (action === 'domain') add(request.domain)
    if (action === 'decline') bus.run('DELETE FROM contact_requests WHERE event=?', event)
    bus.log(event, { actor: 'owner', outcome: 'Sender disclosure decision: ' + action })
  })
}
