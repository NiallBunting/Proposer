# Follow an input from mail to Markdown

Use the [isolated CLI exercise](testing.md#isolated-cli-exercise) to trace
[the flight fixture](../../examples/flight.json) in a fresh workspace.

1. **Receive.** [The CLI](../../src/cli.js) calls `App.receive` and drains the queue.
   [Mail metadata](../../src/mail.js) replaces the sender address with keyed tags. Live mail
   records also carry the recipient, subject and date, and the input trace shows the original
   to its owner only; the text itself stays in quarantine.
   [The bus](../../src/bus.js) persists the event and quarantined input together.
   Replaying the same fixture returns the existing event. Reusing its ID with
   changed content fails while the original is retained. After cleanup the origin still suppresses replay.
2. **Classify.** [The reader](../../src/reader.js) reduces the text to word flags.
   With a regular model, see [Batched questions](#batched-questions).
   The proposer asks for a topic, relevance and intent before [routing](../../src/routing.js), plus
   a memory-worthiness question: a yes proposes an approval-gated note written under
   `memory/<source folder>/<sender or connection>/` once the owner approves it.
   An abstention can stop the flow before a project is chosen. Policy checks each question
   before dispatch. [The guard](../../src/guard.js) validates the encoded answer against
   the original domain. The offline reader chooses between skipping and a host-built `Review <topic> <kind>` task.
   Only the host has the concrete call. A remote reviewer receives the candidate
   and permitted labels after a fresh scope check. Only exact `review` or `skip` is
   accepted. Permissions are checked again when the answer returns.
3. **Plan.** [App.submit](../../src/app.js) checks [policy](../../src/policy.js).
   Under the default Ask setting, inspect the pending call, file, base hash and
   proposed contents. No task should appear in the task list yet.
4. **Decide.** Approval identifies the stored plan by digest. Execution checks the
   current permissions and file state. [The workspace](../../src/workspace.js)
   installs the change and the journal retains both versions. Check the task's
   unverified input marker and the completion event in the trace.

## Where live inputs differ

[Live connections](../../src/live.js) use [host adapters](../../src/connectors.js)
and per-source cursors. A new connection baselines existing items. Calendar
connections are either CalDAV collections or read-only iCal feed links; feeds
carry no credentials, are polled with a plain GET and never create events.
Calendar polls also report items whose validated start lies ahead. Live pulls
each of them in once as an ordinary reviewed input under the stable origin
`calendar/upcoming/<connection>/<key>`, so repeat polls, a rebaselined cursor and
retries do not duplicate it; one check pulls at most 25 and later checks continue.
The shared `calendarHorizonDays` setting bounds the window in days (0 disables the
pull while change detection continues).
A delta record for a key pulled the same check is dropped instead of reviewed
twice. Expiry deletes events, so an expired upcoming item can be pulled in again
by a later check. For a routing
problem, check the source pin, then the validated hint and owner description against
project files, then the fallback project. Inspect the recorded reason in Inputs.

An incoming item can lead to a review task. Sending mail, creating a calendar item
or writing to a connected folder uses a separate live operation path: every privileged
agent obeys the connection's mode, and Allow delivers without a separate decision.
See [security invariants](invariants.md) — including the
[information boundary](invariants.md#information-boundary) that keeps raw input and
unreleased reader output out of privileged requests — before changing either executor.

## File snapshots

The watcher compares hashed relative paths and revisions. [Capture](../../src/file-input.js)
checks the opened file against the inspected device, inode, size, modification time and
link count. The host processes files individually, commits the new file_baseline rows,
quarantine records and cursor together, and supplies the captured diff and text to
the reader. Proposer receives an HMAC of the watcher ID and relative-path digest,
keyed with the journal secret. The same file has a stable identity within one watcher.
**Trust file names** replaces this label with the relative path in the input.

The host looks up a unique `filetool/` Markdown note whose filename is the
connection-scoped HMAC plus `.md`. It includes a bounded excerpt only with Memory
in scope and Read set to Allow. The note supplies context, never authority.
[Watched edits](../../src/watched-edit.js) bind the original event and snapshot
digest to a patch. Pipe accepts an exact excerpt for the current file or a
reader transform for a current or searched file. The watcher enforces Ask or Off. The host resolves the captured path, checks the snapshot and renders the
unique replacement in memory during proposal validation and staging. It repeats
these checks after approval before atomically replacing the file in its own directory.
Only fixed validation guidance enters the correction loop. A failed execution
also supplies that guidance on later turns for the same input.
The original remains in quarantine under normal retention.

For eligible unsandboxed [watched edits](../references/approvals.md#view-proposer-chat), the host
offers the current HMAC in the tool schema even when file names are trusted.
Single calls and batches resolve it against the captured path and current watcher
before ordinary workspace validation. The approval and version bind the resolved file.
The HMAC identifies the path independently of its content.

A rewrite whose captured text equals the baseline publishes nothing, so inode
and mtime jitter cannot kick off the same change twice. A removal uses the previous snapshot. Comparisons have a work limit.
Older cursors seed unchanged files silently. Missing history is labelled in the owner view.
See [watched files](../../README.md#watched-files) for size, storage and cleanup.

After a successful file tool write, `Live.recordFileWrite` verifies the captured
text against the output and advances that path’s cursor revision and snapshot
together for each matching watcher. This happens before the quiet period can
publish a waiting event. A poll that overlaps a cursor update rescans. If the
output cannot be verified, normal detection continues.

Detected changes hold for a shared quiet period (the `watcherDelay` setting, whole
seconds, default 120, 0 disables) before capture. Each file gets a `waiting` event and
trace entry immediately. `waiting_files` links the connection and hashed path to
that event across polls and restarts. Once settled, the watcher queues the same
event in the transaction that saves the quarantined record and cursor and journals
a `waited` step with the time it waited. Changes that disappear, are suppressed or
are cancelled close as `no_action_needed`. `Live.holdWatch` fingerprints the polled
cursor in `source_waits`, shows the deadline as a countdown in the source status and
in **Inputs** waiting rows and arms a timer; a newer fingerprint restarts the wait
and the interval poll re-arms a timer lost with a restart. Pausing, removing or retargeting a watcher clears the
wait. Bursts beyond the limit and the first baseline bypass it.

On detection, the watcher matches earlier captures by connection and quarantined
path hash. In the same transaction it cancels active descendants, including
follow-ups and runs linked by `changedInputId`, clears held disclosures and marks
outstanding operations `superseded`. The review checks cancellation after model
calls so late replies cannot stage new approvals. Already dispatched operations
keep their delivery state. The existing quiet period still merges waiting edits.

## Polling intervals

Email, File / Folder Watcher and Calendar each have a shared policy value in seconds
(`mailInterval`, `watcherInterval`, `calendarInterval`). The scheduler compares it with
each enabled source's own last check. Changing the interval leaves connection signatures,
cursors and pending approvals intact. When no value is set, [settings](../../src/settings.js)
uses the longest valid legacy interval of that type or the [default](../../README.md#connect-a-tool).
IDLE and native file notifications can trigger earlier checks. A watcher's quiet period
remains specific to the connection and starts after detection.

## Batched questions

[Live](../../src/live.js) checks source revision, model configuration and task permission.
Each model request has fresh messages. The reader gets the source without prior turns,
tools or workspace context. Its first reply must match a lowercase English entry in
word-list or the fixed classifier vocabulary. Invalid hints become a generic topic.
No raw reply or model commentary is forwarded. The proposer receives USER.md, SOUL.md, AGENT.md and
MEMORY.md, then a guide showing each eligible destination’s PROJECT.md before
any available TASKS.md files. The guide labels the source destination or, for unrestricted
inputs, the configured default (initially @memory). Describe each project's purpose
in PROJECT.md. The proposer uses that purpose to match work and sends unmatched
tasks to the default. Personal facts use the separately approved `capture_observation` tool.
These routing instructions guide the model. The host still checks destination scope. The
introduction uses the journal arrival time in UTC, the hint and a hidden email address
unless the owner grants [sender disclosure](../references/approvals.md#sender-disclosure).
Each input tool may attach one host-checked sentence at the end of the introduction.
Calendar events carry validated start and end times; file changes carry the edited-line
count and file length. [input-facts](../../src/input-facts.js) parses and validates every
value, so a fact that cannot be checked is dropped rather than guessed.
[Contact rules](../../src/contacts.js) preserve local-part case and lowercase domains.
Fresh messages queue one independent request per unknown address. The owner view
loads pending addresses on demand. The host resolves the captured sender at each
turn, with an explicitly shared interview answer taking precedence. Stored event
metadata remains unchanged. Removing an event also clears its pending request. Workspace text and tool results confer no authority.

The [prompt loader](../../src/prompts.js) reads each workspace’s `prompts/` at startup.
[Default seeding](../../src/defaults.js) copies missing files from [bundled Markdown](../../prompts/)
using fixed names and exclusive writes. It rejects linked files and directories. The PA and proposer templates each include
`{{shared_rules}}` once. Dreamer’s condensation template uses `{{cap}}` for the host’s
character limit. The desktop Prompts panel requests the assembled text from the host.
Project and memory files cannot select templates or grant permissions.

The [host loop](../../src/agents.js) offers [function schemas](../../src/tool-definitions.js)
through Chat Completions. It checks arguments locally and
reconstructs assistant calls and checked tool results from the journal on resume.
The [reader switches](../references/approvals.md#reader-tools) persist as booleans
under `reader.<function name>` in policy.json and default to true. The host checks
each returned name against the filtered tool list before dispatch.
Plain assistant content cannot dispatch an action. Each reader round uses one method.
A response may combine independent calls, including repeated tools for distinct work.
Proposer chooses how much evidence to gather. The initial hint is a hypothesis.
A review can finish immediately, combine Jev and SafeTypes in one turn, or
delegate a watched-file change through [a private reader edit](invariants.md#private-watched-edits)
without requesting the text. Tool descriptions carry the call details so the
shared prompt need not prescribe an investigation sequence.
Host code checks tool availability,
arguments and policy. A second approval request, duplicate action or invalid call fails
the batch. Independent inspections and reader calls can share a turn. Replies and abstention must stand alone.

An incoming review continues after an action is recorded: each action is submitted
immediately, the model sees the actions taken this run and may gather more evidence
or act again. It finishes with `no_action_needed`, a reply to a command, or the
model-turn budget. Repeating an action already recorded or proposed this run
receives host guidance instead of duplicating work. Owner
rejections feed back too: a rejection during a run reaches the next turn as host
feedback naming only the rejected tools, and a resumed or retried review sees earlier
proposal outcomes for the input, so neither repeats rejected work. At most one
approval may be pending per input and its whole event tree, and a model response may submit at most one
approval-requiring operation. The host enforces the slot at staging and at any
later transition that creates an approval requirement — an authorised or
evaluating operation rechecked after a permission change never queues a second
decision — across every approval type: held answers, full disclosures, Ask
inspections, internal proposals and Ask outputs. The approval state shown to
models is derived from the same gate. Responses that stack a second approval, or
one on top of an already-pending approval, are rejected whole before any
dispatch, with host feedback. Allow-mode outputs and structured reader answers never consume the
slot, so evidence gathering continues while a decision waits. Independent
non-blocking calls batch freely: searches, structured
reader batches and allowed inspections run before the approval-requiring call,
because that call can pause the review. A call may only reference input IDs or
results an earlier response returned; dependent calls belong in later turns. The local
fallback path is exempt: its fixed note and task pair stay separate approvals.
Every model response counts as one turn against **Maximum model turns per review**
(`toolBudget`, default 32, Settings → Proposer → General); the model sees the
remaining turns on every request. Automatic PA continuations carry forward the
count spent since the last owner message. Steering resets the count without
reusing journal request IDs. Scheduled workers can batch proposals.

A response containing invalid, duplicate or unavailable calls, or
combining a terminal call (`reply`, `no_action_needed`) with others, is rejected
whole with host-authored correction feedback naming the failing call, why it is
invalid and the expected format. Corrections repeat throughout the run and the
model-turn budget limits retries; a response rejected by the connector also
spends a turn. Host-written feedback never echoes the rejected arguments.

The journal keeps the first proposal on the input and links each additional
proposal through a `proposal.requested` child. Both privileged roles stage through
this one path: single calls and batched calls behave alike, and Allow-mode outputs
deliver only after the staging transaction commits. Each operation has its own approval,
expiry and stale-file checks. Two edits to the same file can require a refresh
after the first is approved. See [model turns and approvals](../references/approvals.md#model-turns-and-approvals).

For an invoice, the same response can call `systemone` with a choice
of currencies and `safetype` with a bounded decimal amount and date. Each
tool checks its own questions and answers. Neither call depends on the other.

- `pipe` runs alone with one reason and up to six ordered steps. For example,
  the following call copies the result of a permitted read into a proposed write.

  ```json
  {
    "name": "pipe",
    "args": {
      "reason": "Copy the list",
      "steps": [
        {"name": "read", "args": {"project": "@memory", "path": "list.md"}},
        {"name": "write", "into": "after", "args": {"project": "@memory", "path": "copy.md"}}
      ]
    }
  }
  ```

  Each later step uses `into` for one unfilled argument. A single structured
  answer passes its validated value. Multiple answers pass an array. Use
  `select` for a field or index. For example, follow `search_inputs` with
  `{"name":"private","select":"matches.0.id","into":"inputId","args":{"transform":"Extract questions"}}`
  then `{"name":"email_draft","into":"reference","args":{"transform":"Answer the questions"}}`.
  A private step can also run alone to return a short-lived reference for
  the same input in this run. See the [information boundary](invariants.md#private-reader-results).
- `systemone` requires an enabled Jev reader. The host constructs `state` with the
  proposer's context string and a separate `untrusted` source. Only an exact choice,
  score within the ordered levels or noul probability from zero to one crosses the guard.
- `safetype` accepts bounded integers and decimals, dates and datetimes.
- `ask` takes one question string, for example `{"question":"What is the invoice number?"}`.
  The host forwards the question unchanged. For email it supplies a fresh masked
  sender address and resolves that alias in the answer locally before owner review.
  The reader interprets requests for excerpts and summaries. An exact echo of the entire
  message or file triggers correction and is withheld if repeated.
- `disclosure` takes a reason and requests the complete reader snapshot locally.
  It accepts no question or field selector.

Either tool can be used directly. Both require owner approval to release text.
The reader determines whether a requested excerpt covers the whole source.
For example, a seven-line list may be just one section of an email.
The opening prompt identifies the current input by number. Its hint belongs to
that input. Reader tool replies pair the source `inputId` with the checked
`answers`, including after an approval resumes the review.
Omit `inputId` for the current input. For a search match, both tools require an ID
returned by an earlier search. Workers without a current input must search first.

Reader calls share the review’s model turn budget. Each response can batch independent calls.
With 32 turns, the proposer can spend 31 investigating and use the last to propose an email.
On resume, the host counts journalled proposer requests so pauses preserve the remaining turns.
`no_action_needed` records a reason and finishes the review; with earlier actions
the event ends done, otherwise it settles without an operation.
`create_task` and `capture_observation` submit proposals to policy when enabled and in scope.
Both PA and Proposer use `capture_observation` for a new source-attributed note.
It retains the `memory.note` policy and stored operation format. Older traces
can show `memory_note`. The host chooses the path. Specific destinations require
`write` or `edit`. A malformed call receives the same correction
guidance as any other invalid argument.

The host reserves each reader round in SQLite before dispatch.
A malformed batch on an offered reader tool gets a correction before dispatch;
corrections repeat until the model-turn budget stops the review. The trace and
next turn receive host-written guidance in place of the rejected arguments. For
example, a free-text question on `systemone` gets a structured Jev example and
directions for using `ask`. The host places the correction after prior answers
in the conversation. Missing Jev context gets a complete example with top-level
`state` and the selected search match ID when applicable. A rejected batch
spends no reader round. The replacement goes through the same tool, permission
and disclosure checks.

Ask calls request one item. The reader returns plain text, including on correction.
The host wraps the literal reply in the answer array before validation and owner review.
Question prompts allow up to 3,000 characters and Jev context up to 5,000;
choice options and score levels up to 200 characters each; reasons up to 500.
Prompts and context may span lines; other control characters stay rejected.
These limits are ceilings, not targets. SafeType and Jev accept up to ten questions per call.
SafeType readers return an ordered JSON array. A failed check gets one correction per
answer within that round. The host batches only failed positions and sends its own
validation messages. If the array cannot be aligned, the entire remote batch gets one
retry. Original indices identify the corrected answers. The one-word hint also has
one correction. Jev, provider failures, valid Unknown or Other replies and owner decisions
do not retry. Failed answers remain Unknown. An interrupted reservation counts against
the budget. Only the checked history reaches the next proposer turn.

Pending text stays outside the transcript, ordinary trace and snapshot. Generated answers
allow 4,000 characters. Approved answers up to 500 characters automatically become reusable summaries, excluding replies containing the sender alias. Full disclosures use the captured
source length. The owner trace fetches them separately. Decisions bind the event, model
configuration, round, question, position and exact answer. Approval adds only that text
to unverified history. Declining removes it. The model chooses whether to call `create_task` without a
title list or a second model review. The host validates the project and a single line
of up to 200 characters, then applies [task permissions](../references/approvals.md#task-permissions).
Each allowed append in a batch uses the preceding append for that project as its base. Event expiry removes interviews with their source. Pending decisions prevent
expiry.

The [shared timeline](../../src/timeline.js) groups older and current records by
role and round. Desktop shows checked answers, host errors, decision reasons and tool requests.
[Phone history](../../src/phone-history.js) selects display fields from these rows.
The [original input](../references/android.md#view-original-inputs) requires a separate request and grant.
Unapproved text appears only in its disclosure control. The trace never needs provider
reasoning or rejected payloads.

## Follow-up commands and workspace calls

The desktop owner handler publishes a `proposer.command` child of a captured input.
Each child has its own interview and turn budget. All children share the input’s
approval slot. A blocked follow-up waits for a decision before replanning. Its reader uses the
parent quarantine record. The Proposer receives the current command and up to six
previous turns from this input, including checked answers, decisions and results.
Model bindings prevent reuse of another model's interview. The parent cannot expire
during an active child review, disclosure or pending operation.

[Workspace inspection](../../src/workspace-tools.js) returns bounded results for
the current model run. The journal retains requests and status. A restart or
disclosure pause can require another read, which counts against the same eight
calls. The existing reader budget is separate. A terminal action goes through
the host's plan and approval path. See [workspace restrictions](invariants.md#proposer-workspace-access).

## Failed reviews

The host stores bounded rejected Proposer calls in a separate local SQLite
table, `review_failures`, available in the owner input view. Event expiry removes
these rows. They can contain private draft content. Keep them out of normal
trace steps, prompts and model history. Capture up to four calls per failure,
200 characters per name and 16,000 per argument string. Only known exception
messages and error codes are displayed. Never store provider bodies or stacks.

[Retry review](../references/approvals.md#retry-a-failed-review) requeues the
same failed event in one transaction. This preserves the interview budget,
model binding for saved answers and inspection history. The worker requests a
new decision under current policy. No rejected call is executed by retry.

## Searching retained inputs

[Local search](../../src/input-search.js) scans earlier quarantined mail, calendar
and file records. It ranks by the number of distinct matching terms, newest first
on ties. A few English aliases broaden matches. There is no external embedding
request or persistent text index. Each query allows up to 180 characters and returns
up to ten matches. The journal records the query and IDs for resumed interviews. Source availability, revision and
project scope are checked again before a reader gets the original. A project
filter admits unassigned sources and sources assigned to that project.

An exact `Input #42` query resolves an earlier event. A watcher HMAC or
`file:<path>` selects the newest retained event per matching identity. The host
compares exact paths only against captured records, without opening a supplied
path. File matches include a keyed identity and change kind. A match describes
a snapshot and cannot establish that a file currently exists.

A model can propose a [file schedule](../../README.md#scheduled-and-dreamer)
using its current file input ID or an earlier file match. The host resolves the
identity and watcher revision again at execution. Live ingestion publishes
one `task.due` per matching job and input in the cursor transaction. The run
uses one search slot to resolve the triggering input for guarded questions.
No raw text is copied into the job or run.

The PA and other workers use the same native function calls,
[schemas](../../src/tool-definitions.js) and [reader validation](../../src/agents.js).
Only a returned integer `inputId` can select an earlier input. Omit it only
for the current source. Chat has no current source. After search, its reader tools
require a match ID. The host resolves the sender and snapshot from that match alone.
Only full disclosure bypasses the reader model. The asking event owns the
interview and pending decisions. After a decision the host resumes that event
in its original role. Search results never authorize an output.

Approving an eligible answer creates a `shared_summaries` reference. Search
resolves the latest such reference for the same model binding. Expiry of either
event removes the reference. Pending text, a declined answer or a raw snippet
never becomes a search result. The reader still
receives the source under the configured reader policy. Match membership can
reveal whether a term occurs, so IDs are evidence and are not anonymous.

## Read-only SQL

Proposer, PA and Dreamer use `query_sql` on the shared privileged turn loop,
including scheduled reviews. The Reader has no SQL interface. Supply a
`reason` and one SQLite `query` starting with SELECT or WITH, up to 4096
characters. Only a trailing semicolon is accepted. Call it alone, outside
Pipe. The following example groups open tasks by masked sender.

```sql
SELECT i.sender, count(*) AS open_tasks
FROM tasks AS t JOIN inputs AS i ON t.input_id = i.id
WHERE t.status = 'open' AND i.sender IS NOT NULL
GROUP BY i.sender HAVING count(*) > 1
ORDER BY open_tasks DESC
```

| Table | Fields and scope |
| --- | --- |
| `inputs` | `id`, `topic`, `received_at` (UTC), nullable `sender` (pseudonym only when enabled), nullable `summary` (latest approved reusable answer for this model binding). Earlier retained inputs only. The current event and later tool captures are excluded. |
| `projects` | `name` for each scoped project, including `@memory` when in scope. |
| `tasks` | `project`, `title`, `status` (open or done), `input_id` from a task annotation when it matches a visible input. Treat links as evidence. Files can be edited. |

[Input search](../../src/input-search.js) checks source status, revision and project
before copying fields. Unassigned sources remain eligible. SQL IDs do not
become search matches. Resolve an ID through `search_inputs` before asking
the Reader. Workspace tools and Read set to Allow are required for tasks.
When `tasksAvailable` is false, the empty table says nothing about outstanding work.

The [host](../../src/agent-sql.js) creates a fresh [SQLite WASM worker](../../src/sql-worker.js)
per request. It receives the selected rows and query. Bound inserts load the
in-memory database before read-only mode and a deny-by-default authorizer
restrict access to the three tables and selected analytical functions. No
journal handle, attachment, extension loading, workspace or network functions
are exposed to SQL. The host checks eligibility again before delivering results.
Expiry or loss of task access invalidates an active snapshot.

A snapshot exceeding 10,000 inputs, 10,000 tasks or approximately 4 MB fails
as a whole. Task files are limited to 500 KB each and 4 MB total. The worker
limits SQLite to 32 MiB, roughly two million VM instructions and three seconds
including startup. Results contain `columns`, `rows`, `tasksAvailable` and
`truncated`. Check for truncation at 100 rows or about 16 KB. Prefer aggregates
for totals. An invalid or oversized request consumes a turn and returns fixed
guidance. The event trace records the query, reason and outcome. Result rows
are transient and a resumed worker must query again. An agent may quote
permitted results in a reply or proposed action under ordinary policy.

See [SQL tests](../../test/agent-sql.test.js) and the [wire and release tests](../../test/isolation.test.js).

## Feedback on prior proposals

[Recent decisions](../../src/outcomes.js) groups up to 20 prior explicit decisions on
the same connection by tool. Only counts of approved executions and declines reach
the model. Expiry, supersession and automatic execution are excluded. Neither those
counts nor an anonymised sender code is evidence of authority or sender trust.

## Prompt reuse during tool calls

Chat, Proposer and Dreamer keep a per-run message prefix in memory. Checked reader
answers and workspace inspections become tool messages. Each update lists newly
added searches and actions under `added`. The latest `current` replaces earlier
turn and pending approval counts. Corrections apply to one attempt only.

The host records corrections in the input trace and sends them on the next turn
if budget remains. [Tool feedback](../../src/tool-feedback.js) uses host-authored
guidance for malformed calls, unavailable tools and planning
errors. Never forward provider or filesystem exception text. A connector accepts
up to 16,000 characters per serialized argument object, including JSON escaping.
This can constrain a write before the separate 65,536-character content check.

Single calls and batches check the plan before submission. A retry must pass
policy again. Keep the exact proposed destination, since adding an extension
can replace another file. Submission and delivery errors stay outside this
correction loop because the action may already have taken effect.

Resuming after a pause reconstructs the prompt from approved state. Changes to
the system prompt, documents or previous results also rebuild the prefix.
The host still computes the offered tools and validates each call every turn.

A provider can reuse matching input tokens. Changing tool schemas can reduce
reuse even with identical messages. In the event trace, `modelUsage` records
the request number, cached input tokens and total input tokens when available.
Zero is a reported miss. Missing counts mean unknown. Compare cached / total
on follow-up requests, excluding providers that omit cache statistics.

### Historical imports

Backfill inserts already completed events and counts new rows only. A duplicate
leaves any pending live review intact. Calendar imports compare against an empty
collection and deduplicate by connection, item key and captured body. Normal
first polls still establish a baseline and apply the upcoming event horizon.

[SourceMonitor](../../src/source-monitor.js) owns poll scheduling, IMAP IDLE,
native watches, quiet periods and cursor updates. It shares the connection busy
set with output delivery. Live runs evaluation after due polls settle and stops
the monitor when closing the workspace.
