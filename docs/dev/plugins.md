# Bundled tool plugins

The [registry](../../src/plugins.js) is the shared, renderer-safe description
of a tool family. Its interface borrows MCP's tool listing, named calls and
JSON schemas. It has no transport or dynamic server loader. Implementations run
as trusted host code. Review them like any connector with network or file access.

1. Add a declaration to `registerPlugins`. Use a unique lowercase namespace.
   Declare `name`, `schema` (trigger help), `fields` (text or labelled choices),
   optional `credential` label and `tools`. Connection fields persist in
   connections.json. Put secrets only in the existing vault. List any additional
   endpoint identifiers in `identity` so changing them invalidates credential
   reuse and the polling baseline. Set `destination` to the connection field
   to show on approvals when URL or path is unsuitable.
2. Each output key has the form `family.action`. Supply a label, description and
   closed map of required bounded single-line string fields. The host adds
   connection and reason, maps the model name `family_action` to the policy key,
   and checks the exact argument set. The catalog, settings, approval labels
   and model schema derive from the declaration. The owner configures each
   output separately per connection.
3. Register the matching adapter in [connectors.js](../../src/connectors.js).
   Implement `validate(connection)`, `validateCall(connection, call)` and
   `call(connection, secret, call, uid)`. Keep extra semantic validation here.
   For a quarantined string response declare `result: 'input'`. Return at most
   65,536 characters. Other outputs return no content. An interrupted external
   delivery is uncertain and never automatically replayed. Browser reads and
   searches instead fail when no result was saved. A search failure can stage one
   separate provider operation under its own policy. An Allow batch cannot
   introduce an extra Ask. See [Browser](../references/browser.md).
4. For a polling source add `trigger` with a label and interval in seconds.
   Its optional `field` names a connection field whose empty value disables
   polling. Optional family-wide integer `settings` use namespaced keys,
   title, label, unit, description (`desc`), min, max and initial value.
   Implement `poll(connection, secret, cursor, settings)` returning a JSON
   cursor and records with bounded text in `body`. Baseline silently on the
   first check. Use a digest for the cursor. A cursor is stored outside
   quarantine. Keep raw data and error details out of metadata and logs.
5. Exercise the [browser adapter](../../src/browser.js) pattern with synthetic
   responses. Check invalid calls, Off, stale approvals, credentials, duplicate
   polls, and the [information boundary](invariants.md#information-boundary).
   Run the [test workflows](testing.md).

The host commits trigger inputs with the cursor. Tool results are already done
when committed with the operation. Only their input numbers cross back to the
caller. A running review can resolve its own new results in addition to earlier
inputs. Connection revision and project checks still apply. Calendar retains
its existing event topic, feed restrictions, backfill and upcoming-event logic
for compatibility. Mail, file watching and models retain dedicated adapters.

The [connector entry point](../../src/connectors.js) keeps connection and call
validation together. The [calendar adapter](../../src/connectors/calendar.js),
[mail transport](../../src/connectors/mail.js) and [watched paths](../../src/connectors/files.js)
implement provider operations. Callers should use the entry point for dispatch.

### Calendar queries

The [live agenda](../../README.md#live-calendar-briefings) uses the polling transports without
touching cursors. The host validates the date range and zone before fetching. A time-limited
[worker](../../src/connectors/agenda.js) expands recurrence rules and selects overlapping events.
Floating times use the requested zone. More than 50,000 candidate occurrences, 100 matches,
8,000 result characters or unsupported range overrides fail the read. A partial agenda could
mislead the owner about availability.

A successful query commits a completed `plugin.input` linked to the caller, never a calendar
change. An Allow query lets a scheduled worker keep gathering information before its final
action. Ask still stops for a decision. Inspect the operation and result number in the journal.
