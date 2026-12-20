import React, { useState } from 'react'
import { Row } from './controls.jsx'

export default function Contacts({ app: { contacts, roleUsernames, run } }) {
  const [query, search] = useState('')
  const [value, edit] = useState('')
  const results = contacts.filter((entry) => entry.toLowerCase().includes(query.trim().toLowerCase()))
  return (
    <section className="panel">
      <header>
        <h2>
          Allowed contacts <b>{contacts.length}</b>
        </h2>
      </header>
      <p>
        Share an exact address or just a domain with Proposer across all mailboxes. Add both separately to
        share the domain for other senders, or add *@domain to admit every username there. Role usernames such
        as no-reply@ or support@ are always visible; Proposer sees them as username@domain code until you
        allow their domain here. This never verifies a sender or permits replies.
      </p>
      {/* Read-only: these role usernames are always admitted and cannot be edited here. */}
      <p className="muted">Always visible usernames, domain masked: {roleUsernames.join(', ')}</p>
      <form
        className="contactControls row"
        onSubmit={(e) => {
          e.preventDefault()
          run('contact', { action: 'add', value }, () => edit(''))
        }}
      >
        <input
          className="grow"
          aria-label="Email address or domain"
          placeholder="name@example.com, example.com or *@example.com"
          value={value}
          onChange={(e) => edit(e.target.value)}
        />
        <button className="secondary" disabled={!value.trim()}>
          Add contact
        </button>
      </form>
      <div className="row">
        <input
          type="search"
          aria-label="Search allowed contacts"
          placeholder="Search allowed contacts"
          value={query}
          onChange={(e) => search(e.target.value)}
        />
      </div>
      {results.map((entry) => (
        <Row
          key={entry}
          title={entry}
          desc={
            entry.startsWith('*@')
              ? 'All usernames at this domain'
              : entry.includes('@')
                ? 'Email address'
                : 'Domain only'
          }
        >
          <button
            className="secondary"
            aria-label={'Remove ' + entry}
            onClick={() => run('contact', { action: 'remove', value: entry })}
          >
            Remove
          </button>
        </Row>
      ))}
      {!results.length && <p>{contacts.length ? 'No matching contacts.' : 'No allowed contacts yet.'}</p>}
    </section>
  )
}
