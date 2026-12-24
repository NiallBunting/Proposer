# Architecture review and first implementation

## Live connections and operations

[Live](src/live.js) coordinates one workspace. Its [source monitor](src/source-monitor.js)
and [operation executor](src/execution.js) share the journal, credentials and busy
connections. Keeping them in process lets a delivered file write advance the
watcher baseline in the same transaction that records the outcome. This coupling
requires both services to use the same connection identity and busy set.

[Agent actions](src/agent-actions.js) bind a turn to its actor and event.
The [approval rules](docs/dev/invariants.md) apply to single and batched calls.
Role-specific context and eligibility stay with each caller.

## Private reader work

[Pine's tools](../pine/src/tools.ts) pass results between workers and record
their trust. [Pipe](src/pipe.js) binds the previous result to one named argument.
A field selector handles structured data without evaluating expressions. Only
the last call can act, so an approval never authorizes a later operation.
Private reader text stays inside the reader boundary. [Per-run references](docs/dev/invariants.md#private-reader-results)
trade cross-run reuse for protection against correlating hidden values. The
existing watched-edit executor still binds the approval to the original capture.
Local drafts have no SMTP path, even on connections configured to Allow.

## Bundled tool plugins

The [plugin contract](docs/dev/plugins.md) adapts Pine’s named tools in
`mcp/web.ts`, provider choices in `src/engines.ts`, connection-time address checks
in `src/net.ts` and baseline polling in `src/sources/http.ts`. Each search provider
has its own permission because a fallback would send the query to a different
recipient. Static registration keeps executable code outside the workspace.
A signed-in browser and JavaScript rendering would add network and session
authority beyond a text fetch. Only public IPv4 HTTPS pages are supported here.
Pine can return external text to a tainted session. Proposer stores it in
quarantine and gives the caller an input number. This keeps the reader boundary
and avoids recursively starting reviews for an agent’s own searches.

For [search recovery](docs/references/browser.md), the host records each
provider as a separate operation. A fallback has a new token and cannot cascade.
The temporary DuckDuckGo window adapts the isolated renderer in Pine’s
`desktop/electron/browser-host.ts`. Proposer omits the debugger bridge and
Playwright server. Only the desktop owner can reopen the recorded query, see
captures or import visible text. An in-memory partition and a restricted HTTPS
handler keep browser credentials and arbitrary destinations out of the session.
Supporting only HTML forms limits compatibility with scripted challenges.

## Workspace changes

The [workspace permissions](docs/references/approvals.md#workspace-tools) separate
the owner's decision to allow host access from consent to change a particular file.
PA and Proposer share the same destination check, including for absolute paths.
Pine’s workspace view also guards linked paths. Here the broker reuses the managed
path walk and rechecks it at execution. A removal moves one file into token-specific
trash so a restart can distinguish a completed move from an unrelated disappearance.
This preserves the original file and limits removal to the same volume.

## Dreamer memory and conversations

[Dreamer](README.md#scheduled-and-dreamer) adapts Pine’s private notes and shared profile.
A journal run ID groups jobs and follow-ups. Earlier model conclusions can otherwise become
self-reinforcing instructions across nights. The host supplies recent PA turns and checked
interview answers under the review switch, preserving source and model boundaries. A separate
versioned session record keeps the single model action available for useful memory changes.
The host owns the report path and the owner controls the persona.

## File-triggered schedules

Pine’s timers in `src/timers.ts` wake an agent for scheduled work. Proposer
reuses its existing scheduled worker and policy checks for file events. Matching
at watcher commit avoids a second polling loop and keeps quarantined paths out
of the schedule. Binding to the watcher revision prevents a repointed watcher
from silently inheriting instructions. This also means configuration edits can
require rebinding. See [input resolution](docs/dev/input-flow.md#searching-retained-inputs).

## Threads and scheduled work in 0.4

The [PA](src/assistant.js) uses thread-scoped history, a bounded document protocol and brokered actions. A thread project is a default, not a capability boundary. Global and inline decisions share the original operation token. Only a workspace-enabled model can request documents and writes. The [proposer router](src/routing.js) matches owner source descriptions and validated hints to project files. The [Dreamer](src/dream.js) adapts Pine’s five jobs to the [local event queue](README.md#scheduled-and-dreamer). Publishing a batch before draining preserves order without estimating gaps between jobs. Local calendar dates deduplicate nightly work, source event IDs identify declarations and committed changes, and manual runs use fresh IDs. A separate calendar checkpoint keeps reflection independent of chat scan progress. Dreamer uses a dedicated maintenance policy for the exact @memory paths MEMORY.md and USER.md. Checking the entire rendered document at proposal and execution lets owners write longer files without hiding context or allowing partial edits to bypass limits. See the [current coverage review](docs/SPEC-REVIEW.md) for the remaining gaps. Earlier architecture notes below describe the stages of development.

## Live connections in 0.3

See [the current coverage matrix](docs/SPEC-REVIEW.md) and [connection guide](README.md) for the latest implementation. The Pine analysis below records the original prototype decisions. The [live controller](src/live.js) now binds each named instance to encrypted credential references, polling state, description, project routing and output permissions. [Protocol adapters](src/connectors.js) run only in the host. The [settings view](desktop/settings.jsx) sends commands through owner IPC. The project task flow now accepts bounded vocabulary and intent combinations across sources. Example projects are seeded only in sample storage.

## Decision

Start a separate core that borrows Pine's event vocabulary and lifecycle patterns. Keep Pine intact as a reference and potential integration source. The decisive difference occurs **before publication**. In this design the mail adapter must separate raw content from routable metadata before any ordinary subscriber, log, replay or UI feed sees an event. Installing a guard as one more subscriber would be too late.

The [brief](SPEC.md) defines the target. The first slice tested one project and two outputs. The desktop milestone adds multiple project directories, three agent outputs and direct owner edits. The implementation choices below are provisional. They do not settle the provider, production sandbox, storage retention or UI questions.

## Desktop milestone

[Electron](desktop/main.js) loads a bundled local renderer with sandboxing, context isolation and a restricted preload. IPC checks the main frame and calls a fixed [owner command dispatcher](src/desktop.js). Raw email is fetched only on demand. The renderer is trusted as the owner. React renders untrusted content as text. It has no direct filesystem access.

[Settings](src/settings.js) bind each built-in actor to a single project, with detached represented by an empty string. Ingestion flags, reader enablement, the sender field, daily UTC trigger and output modes persist in versioned policy.json. Agents cannot change these. The broker checks current attachments and modes just before writing. Owner edits are separate pre-authorised operations in the same journal. Their targets are a finite set of Markdown documents and broker-validated configuration. The UI aggregates tasks from all project files.

The [reader implementation](src/reader.wat) replaces the initial Node subprocess. The trusted tokenizer reduces each message to an eight-bit word mask. A fresh import-free WebAssembly instance receives only this mask and a question number. It exports one integer function, has no memory or tool interface and cannot initiate a callback. The host converts its integer to a finite response, then validates it. It never receives workspace paths, secrets, sender, project files or an IPC handle. This is a purpose-built classifier. Arbitrary model plugins are outside this trust model.

## Read-only agent SQL

Pine's [store](../pine/src/store.ts) keeps event metadata and payloads together.
Reuse event IDs and topics for correlation. Keep model SQL off the operational
store because even a count or predicate could disclose a quarantined value.
The host builds [scoped rows](docs/dev/input-flow.md#read-only-sql) before
executing SQL in a new SQLite WebAssembly worker. This costs startup and
projection time on each call but avoids a second durable copy, stale indexes
after revocation and native queries that can outlive the host deadline.
Regular and Jev-derived evidence follows the same release rules. Only approved
reusable summaries are projected from interviews. Files remain authoritative
for tasks and the ordinary action broker still owns writes.

## Pine findings

Reviewed the local checkout at commit `028a9d8a`. Paths refer to that checkout. No Pine code or dependencies were copied. Its MIT licence requires retaining the notice when distributing substantial portions.

| Pine implementation | Decision and reason |
| --- | --- |
| [SourceApi](../pine/src/sources.ts), [mail](../pine/src/sources/mail.ts) around lines 773 and 819–858 | Adapt start/abort, IMAP UID validity and cursor handling. Pine starts sources for conversation subscriptions, emits sender, subject, body and attachments, and caps catch-up. Own subscriptions by integration, persist before cursor advance and separate historical import. Keep sending credentials out of the reader. |
| [Bus.publish](../pine/src/store.ts#L153), replayPage, [router](../pine/src/router.ts) | Reuse topic, source, cause, trust and hop concepts. Pine persists optionally and dispatches async subscribers, logging failures. Use mandatory inbox persistence, unique delivery identity and durable work status. Only fixed routes consume sanitised events. |
| [Timers](../pine/src/timers.ts), [utilities](../pine/src/util.ts), [Limiter](../pine/src/limiter.ts) | The standalone limiter and topic matching functions are extraction candidates. Adapt cron parsing and test vectors when real schedules arrive. The whole timer module depends on Pine config and routing. A UTC day key suffices today. |
| [HTTP owner prompt](../pine/src/http.ts#L520), [config](../pine/src/config.ts), [agents](../pine/src/agents.ts), [goals](../pine/src/goals.ts) | Adapt owner-only objective controls, round limits, isolated external sessions and agent configuration. Pine submits chat to an agent session and attaches goals to conversations. Persist objectives in project files and turn chat into an authenticated event. Never infer owner authority from quoted mail. |
| [Typed questions](../pine/src/ask.ts), [decision adapter](../pine/src/decisions.ts), [router check](../pine/src/router.ts#L338) | Reuse the adapter/validator separation. Change the accepted wire types, strip confidence and keep rejected data out of ordinary logs. |
| [Permissions](../pine/src/permissions.ts), [agent gate](../pine/src/agents.ts), [sandbox helpers](../pine/src/security.ts) | Pine uses ordered global and agent rules with target globs and last-match precedence. Replace this with a closed output registry, role checks and exact approvals. Evaluate OS helpers independently before reuse. A writable agent working directory cannot be the authoritative store. |

## Reviewing worker instructions

[Self reflection](README.md#set-up-your-pa-and-review-its-work) adapts Pine's
[file-based agent context](../pine/src/agents.ts) and the
[agent-tuning](https://github.com/adam-s/agent-tuning) idea of evaluating a run
against explicit goals. The host records template names during prompt assembly
so a later review can use the logged instructions even after a restart or edit.
The review uses the current SOUL.md as the standard. It receives excerpts from
the worker trace, excluding raw captures and inspection payloads.

The [review queue](src/reflection.js) uses one slot per PA thread and one per
completed Proposer or Dreamer event. A background tick claims one due row before
sending, preferring a missed review on crash to replaying private context.
Only reflection permits an optional tool call in the regular worker adapter.
A no-op needs no reply tool. The sole offered action is the ordinary exact-match
edit, scoped to SOUL.md and the reviewed worker's templates. A child event
binds the model and template list and uses the normal versioned executor.
The host always resolves these targets inside the workspace, even with Sandbox
off. Templates count as outside for Ask for outside. Other roles gain no
access to the prompt namespace. The review remains a tainted trace entry,
separate from the worker's reply and elapsed time.

## Smallest useful slice

The offline fixture produces “Review flight request” using the same template as any other topic. A regular model decides whether to call `create_task` and supplies the title directly. Matching a template conveys no authority. Allow now covers arbitrary validated titles, so each task retains its unverified input reference. Existing pending drafts keep their approval requirement. The separate review-or-skip decision applies only to fallback candidates. The owner can inspect, deny or approve the change, then see the same task in Markdown and the CLI. A later daily review counts open tasks without promoting their claims. This exercises the authority boundary before introducing model variability. The count is a minimal maintenance example, not semantic consolidation.

| Contract | Current implementation |
| --- | --- |
| Event source → bus | [mail.js](src/mail.js) accepts a fixture ID, simple address and bounded body. [Bus.publish](src/bus.js) records ID, time, topic, origin key, metadata, parent, hops, trust and delivery state. Raw JSON and the queued root commit together. Same ID with changed content fails. |
| Agent → input guard | [reader.js](src/reader.js) instantiates one stateless module per email. [interrogate](src/guard.js) accepts a function from a copied question to canonical JSON and a separate audit callback. Only validated values return. [propose](src/mail.js) gets metadata, a read-only-by-value routing snapshot and the question channel. The routing snapshot currently contains the assigned project, a fixed topic and visible output. |
| Tool → policy | [policy.js](src/policy.js) maps output names to argument checks, fixed targets and deterministic rendering. `decide(config, actor, call)` checks role, project and arguments before applying the configured mode. Adding an output requires adding an allowed actor and an explicit route. No general file writer, shell or policy-changing tool exists. |
| Owner → executor | [App.review](src/app.js) consumes a pending SHA-256 digest of the stored plan. The plan binds the event, operation, arguments, target, prior content hash and full post-image. A review summary also pins its source hash. Only the stored plan can be executed. Policy and file preconditions are checked again before installation. |
| Workspace → history | [workspace.js](src/workspace.js) reads Markdown as authoritative, restricts targets to registry files and stages a same-directory rename. SQLite stores both images, actor, time and event. A durable writing state permits recovery after rename. Only executed versions appear in history. A child event records completion and has no automatic handler. |
| Clock → worker | [App.tick](src/app.js) deduplicates by UTC date. The deterministic dream role receives a count and can only propose a summary. The desktop checks the opt-in schedule each minute. Manual reviews use separate event IDs. |

Operational state is separate from user files. The single SQLite journal holds the inbox, quarantine table, trace, HMAC key, pending operations and versions. The prototype serialises handlers under a write transaction. Up to three attempts are possible before interrogation. Once a question is recorded, a processing error ends the event. There is a four-hop ceiling and child events are terminal. A production worker needs short transactions, durable question reservations, leases, backoff, idempotent effects and a dead-letter review view. A process crash can roll back the current interrogation budget.

## Jev and ordinary reasoning

The proposer uses native function calls so the host can offer only eligible operations
and remove reader tools when the budget runs out. A provider that returns prose alone
cannot start an operation. The journal stores checked requests and results for replay.
Workspace Markdown helps the proposer avoid duplicates. The provider sees that context,
and the proposer can include relevant details in a reader question or Jev state.

We adapt Pine’s `src/systemone.ts` wire format for Jev choices, ordered scores and
noul probabilities. Scores and probabilities remain numeric evidence. The host never
turns a probability into permission. Ordinary readers extract numeric and calendar facts
or return text for approval. Both adapters use the same independent domain validator.
For the separate fixed task review both must supply exactly `review` or `skip`.
A failed call never silently sends context to a different provider.

[Adaptive input review](docs/dev/input-flow.md#batched-questions) uses separate stateless
requests on the same model by default. Reader, proposer and PA share no message history.
This simplifies setup but trusts the provider with raw inputs. Existing dedicated readers
remain usable. The first reader answer passes a dictionary check before adaptive
questioning. A larger vocabulary improves coverage and increases the information
one answer can convey. Numeric bounds and choices also limit capacity without proving
truth or confidentiality.

Each regular batch can correct failed answers once while preserving its original
question positions. Reader calls share the review’s model turn budget so later
questions can build on earlier answers. Independent calls can share a turn, so this
bounds adaptive depth while allowing more reader requests and greater disclosure
through validated answers. Jev uses a single structured System One request per batch.
The owner can release an exact field, passage or generated answer to the proposer.
The host wraps proposed memory text with provenance and chooses the destination. Memory notes bypass
model review and require owner approval. Private file baselines let the reader and owner
see the same historical change after restart without reopening a possibly different file.

## Conflicts and risks

| Tension | Required treatment before real data |
| --- | --- |
| A compromised reader with all personal context can leak it through valid choices, timing or repeated messages. | Minimise each snapshot. The classifier sees only word flags and a question ID. Budget across senders and projects, fix timing where necessary and test collusion. A valid hint can still be false. |
| The spec places guards after the bus and also requires secret raw content. | Separate the raw store and its credentials from every consumer. This prototype uses logical separation in one plaintext database. The trusted host can read everything. Never give a model the database, CLI, environment or trace access. |
| Model isolation and unrestricted context conflict with hosted inference. | The fixed WebAssembly ABI cannot host arbitrary LLM adapters. Require an OS-enforced sandbox with denial tests for network, filesystem, credentials and process creation before running untrusted adapters. |
| Approval of text, belief in a claim and authority to act are different decisions. | Provide an owner-only escaped preview and edit flow. Bind disclosure to a specific recipient and exact bytes. Retain taint on derived records and require a second normal tool decision. The current raw view never forwards content. No unrestricted release is implemented. |
| Allow can combine with other outputs to bypass Off or amplify harm. | Keep scopes narrower than policy. Forbid generic edits to policy, instructions or executable files. Limit aggregate effects and recheck revocation. Approval tokens are identifiers, not authentication. Require an authenticated owner channel before adding a web API. |
| Stable addresses aid correlation but neither authenticate senders nor anonymise domains against key compromise. | Domain-scoped local HMAC and independent domain HMAC use a private random key. The fixture parser preserves local case and folds domain case. Design canonicalisation, separate key custody, rotation and reversible owner disclosure before live mail. Backlog processing needs a hard ban on external effects. |
| Editable files, automatic history and deletion conflict. | The prototype versions broker writes only. Concurrent broker writes serialize, stale plans conflict, and an external edit racing the final rename can still be lost. No hostile local users are assumed. Use a controlled editor, immutable revisions, explicit merge/restore and retention rules. Watchers cannot guarantee every intermediate save. Backups, SQLite and audit logs also need deletion semantics. |
| A database transaction cannot guarantee exactly-once external delivery. | Local recovery recognises a matching post-image. For external tools require provider idempotency keys or reconciliation after uncertain delivery. Never blindly retry an irreversible effect. |
| Repeated observations and summaries can launder untrusted claims. | Carry evidence IDs, confidence class and supersession links per record. Preserve conflicting claims, distinguish owner declarations from inference and keep generated summaries out of instruction files. |

## Original delivery plan and remaining work

1. **Implemented here.** Run the fixture through approval, project update, task view, version, event trace and separate daily summary. Test bad wire values, changed plans, duplicate delivery, revocation, conflicts and interrupted writes.
2. **Harden isolation.** Split broker, quarantine and reader identities. Add sandbox denial tests, durable interrogation accounting and owner-only disclosure review. Test that secrets never reach logs, network, proposer or worker snapshots. Select a model only after these tests.
3. **Owner workspaces.** Desktop approvals, Inputs, project and memory editors, version restore, global tasks and command chat are implemented. Standalone tasks, dedicated diffs and authentication beyond the local OS user remain open. Preserve provenance through manual edits and rollbacks.
4. **Bounded autonomy.** Extend the in-app daily review to objective-scoped workers, memory and notification tools, lifecycle limits and additional triggers. Prove child events cannot recursively trigger identical work. Test consolidation against duplicated and contradictory evidence.
5. **Mail integration.** Adapt read-only IMAP ingestion and contact disclosure, then add a separate historical lane with zero external effects. Test cursor recovery and batch quarantine before introducing separately authorised email actions.

Browser automation, payments, purchasing and broad multi-agent coordination remain deferred. The open deployment choices include sandbox technology, local versus hosted models, retention, authority for direct edits, contact disclosure and how much context a particular reader truly needs.

## Policy boundaries and workspace lifetime

The proposer chooses the question and candidate. The host narrows the response domain before dispatch and checks the original options on return. The reader gets no executable call. The optional fallback reviewer can select a label. Proposer and PA can supply open-ended task titles and document text. The host lists allowed tools, connections, targets and readable files before the request, validates the returned schema and rechecks permissions. Each tool has its own [approval rules](docs/references/approvals.md#task-permissions). See [input flow](docs/dev/input-flow.md).

Custom schedules use versioned JSON. As in Pine's timers, the clock publishes work. The desktop controls map to calendar fields and Intl time zones without a cron parser. A per-job local date key deduplicates repeated hours. Each model-backed run uses Proposer’s action loop with zero reader rounds. The host binds pending actions to the saved schedule digest. The project is routing context. The model has the same workspace visibility as an unpinned Proposer. One operation per event keeps approval and recovery unambiguous, so a Dreamer tool proposal takes precedence over local maintenance. The fixed project-summary worker is retired. File edits in Finder bypass the broker. Cleanup preserves event identities for cursor safety and separates file history from chat and input payloads. See [storage and testing](README.md#events-storage-and-testing).

## Security boundaries

Proposer separates two boundaries that are easy to confuse. The **information boundary**
controls what privileged agents may receive: raw inputs and unrestricted reader output
stay in quarantine and cross only through a validated dictionary hint, a validated Jev
or SafeType response, an owner-approved text answer or disclosure, or deliberately
exposed source metadata — always checked by host code, never by another model. The
**action boundary** controls what they may execute: registry policy, per-connection
output modes, sandboxed tools and owner approvals.

Once information passes an authorised release it may circulate freely inside the
privileged zone, within the owner's sharing and access settings; there is no permanent
taint tracking, and released information is not guaranteed to be true and confers no
authority to act. Every privileged agent — Proposer, PA, scheduled runs and the Dreamer
— obeys the same per-connection output mode, so Allow means automatic execution for
whoever holds that tool, recorded as a policy dispatch rather than an owner decision.
The [quarantine-release invariant](docs/dev/invariants.md#information-boundary) states
the rule; [isolation tests](test/isolation.test.js) trace randomly generated canaries
through both sides of the boundary.

## Event conversations

The [current tool permissions](docs/references/approvals.md#workspace-tools) can
change during generation. PA and Proposer bind the turn to its context and refresh
internal tool modes at eligibility checks. Each response remains limited to the
tools offered in its own request. This preserves useful replies across policy
edits while keeping disclosure settings, file grants and connection identities
fixed. Connection output modes remain part of the destination binding.

A context change can restart the latest safe PA turn once under the same model.
[Continue](README.md#pa-conversations) instead records a new chat event keyed
to the failed message. This keeps intervening history in order and lets the host
reject duplicate clicks. Neither path replays a turn that could have run Bash
or staged an operation.

Input triage accepts [batched model responses](docs/dev/input-flow.md): independent information-gathering calls run together, validated whole against current policy before any dispatch, with at most one approval-requiring operation per response. The non-blocking calls execute before that operation, which can pause the review; dependent references to not-yet-returned IDs are rejected. The prompt describes goals and leaves tool selection
to the assistant. Linked child events preserve one operation per event and independent approval decisions. External-output arguments are validated at preflight, so a malformed batch fails before any consequential call, and a single journal transaction keeps staging atomic. The [approval invariant](docs/dev/invariants.md#approval-invariant) is enforced on every transition that creates an approval requirement — including an authorised or evaluating operation rechecked after a permission change — and the approval state shown to models comes from the same gate. The deterministic local fallback's memory note keeps its own memory.requested event and stays exempt; model-generated memory proposals consume the slot like every other approval. Reader calls remain sequential and each consumes a round, so the proposer can use checked answers before choosing an action.

[Approval revisions](docs/dev/invariants.md#7-approval-invariant) use a fresh event and token so a stale click cannot approve changed content. Superseded plans remain in the journal. Separate PA requests can coexist, so the revision option is offered only for an unambiguous pending action in the same thread. Input workers share one decision across the input tree.

[PA history](src/chat-history.js) rebuilds context from earlier retained events in the same thread. Pine stores session compaction summaries in [agent task metadata](../pine/src/agents.ts). Proposer defers a bounded local pass on the event loop and saves only two event IDs per thread in `chat_windows`. They mark how far to shorten messages and how far to skip intervening turns after the opening. Monotonic updates prevent older jobs from undoing newer work. Conversation expiry removes the boundaries. Rebuilding excerpts from the journal reflects current operation states and avoids a second model call.

The [history budget](README.md#pa-conversations) measures serialized `previousActivity` alone. A completed reply can trigger compaction. A request already over the threshold can proceed with its original snapshot while the next window is planned. Large bursts use immediate excerpts to respect the ceiling, reserving space for the opening. Whole turns make the reduction approximate. Excerpts can miss details and character counts do not measure the model’s token limit. History remains evidence only.

PA chat uses the Proposer function-call loop so tool permissions, reader validation and inspection approvals have a single implementation. A chat starts without an input, so [search](docs/dev/input-flow.md#searching-retained-inputs) must supply a checked ID before a reader call. Chat uses `reply` in place of silent triage completion and keeps its own thread history and approval identity. Native tool calls require a function-capable model and return timing and usage after the response completes.

PA, Proposer, scheduled and Dreamer turns share streaming tool calls. During a stream the host exposes
provider reasoning to the owner view through a temporary per-request buffer.
Desktop opens the section on the first fragment and sends subsequent text
updates over dedicated IPC at most once every 40 ms.
It assembles function fragments by index and requires a terminal finish reason
before passing the response through the regular JSON tool checks. A broken
stream discards the buffer. Jev choices and reader responses stay on their
existing guarded paths.

Chat and Inputs project the same ordered journal into turns. Pine's [chat scrolling](../pine/desktop/src/lib/chat-scroll.ts)
informs the PA view. Inputs keeps the owner's reading position while later entries arrive.
Journal writes schedule a coalesced desktop refresh. Opening a submitted input can therefore
precede completion of the model calls. No second transcript store or model session is needed.
The owner can inspect the source and decide an exact request without adding the source to PA context.

Desktop Chat uses the source event ID for a temporary sidebar entry. A source turn
reads the owner trace and keeps its original command, approval and disclosure paths.
Only the input viewer fetches raw content. The shared composer and work log use
the same event and request keys for streaming across all roles.

Pine’s [busy prompt options](../pine/src/http.ts) inform the two delivery modes.
After yield uses ordered journal events. A worker must claim an `after_yield`
event before reading it into model context or triggering Dreamer. Cancellation
competes for the same state and clears the text while retaining the event number.
Steering uses a unique ID for each correction and a pending list bound to an
active model request, including the final turn. Cancellation removes that entry
and replaces its journal text with a cancellation record. The host records each correction on that
event and discards the superseded response before tool dispatch. Rebuilding
context replays owner corrections without granting tool authority.

The [turn budget](docs/references/approvals.md#model-turns-and-approvals) counts
responses. Independent calls can share a response, so the budget bounds model
round trips but does not bound the number of effects. Host validation and exact
approvals still apply to each action. Journal request IDs stay monotonic across
steering resets. PA continuations persist the previous count in event metadata.

A PA thread shares one model approval across its message roots and child actions.
A blocked owner follow-up can enter `waiting_approval`. The evaluator rechecks the
latest request once the slot clears. It never queues the blocked tool call for
automatic execution. This lets the owner revise an earlier draft while another
message is waiting.

The event viewer keeps its timeline. Each request records tool names and the static
system instruction when first used or changed. The dynamic workspace message stays
out of these entries. Event expiry removes them with the rest of the trace.

## Approval lifetime and review timeouts

SQLite records the [24-hour deadline](docs/references/approvals.md#how-long-you-have)
when a request enters the pending state. The scheduler and decision handlers check
the same deadline, so restarting or partially answering a batch cannot extend it.
Older journals use the last matching request trace or the event creation time.
Disclosure expiry clears held text and queues the existing interview with its remaining
question budget. Action expiry ends that operation to avoid automatic resubmission.
Only a timed-out Proposer inference can repeat once, before validation or dispatch.
This can incur another model charge. Jev and regular reader budgets stay unchanged.

## Proposer tools and follow-ups

A [follow-up command](docs/dev/input-flow.md#follow-up-commands-and-workspace-calls)
is a child event so the one-operation-per-event invariant survives multiple owner
requests. The guard keeps control of source access. The same model can inspect
eligible workspace files and propose changes during initial review and follow-ups.

Pine's [sandbox filesystem](../pine/src/sandbox-fs.ts) and [macOS profile](../pine/src/security.ts)
use a common execution boundary for file tools and commands. Proposer adapts the
deny-by-default process profile for read-only Bash by default. Copying a bounded snapshot
costs startup time but keeps live project files, credentials and the journal outside
the shell. As in Pine, the owner can turn isolation off for direct host access.
Store this choice separately from project files. The broker still handles edit
and write approvals and recovery. Direct Bash changes bypass that history.
See the [workspace access rules](docs/dev/invariants.md#proposer-workspace-access).

## Sender disclosure

Pine's `src/sources/mail.ts` filters incoming messages by address or domain.
Proposer uses those scopes for disclosure and continues processing unknown mail.
The owner journal keeps [contact rules](src/contacts.js) outside worker-editable
files. A separate request keyed by input can coexist with a task approval and
expire independently. This keeps permission to see a sender separate from permission
to act. See [sender disclosure](docs/references/approvals.md#sender-disclosure).

## Searching earlier inputs

Pine’s `src/search.ts` configures external web search. Sending personal input
queries or quarantined text to a web provider would widen disclosure. Proposer
instead ranks sparse keyword matches over retained records locally. This avoids a
second sensitive corpus and follows source expiry immediately. The cost is a
linear scan and limited synonym recall. Model-directed query expansion can help.
The [reader protocol](docs/dev/input-flow.md#searching-retained-inputs) handles
questions by ID. Reuse requires a separate owner choice because the existing
disclosure prompt authorizes a specific review.

`ask` takes one question about the current input or a selected search match.
Keeping the complete reader snapshot behind [a separate disclosure call](docs/dev/input-flow.md#batched-questions)
prevents a field selector from silently replacing a reader answer with the whole note.
Both paths share the same round budget and owner review.

## Android and the headless host

[Phone pairing](docs/references/android.md) adapts Pine’s mobile bridge and single
running service. Electron main already owns OS credential access, schedules, the event
journal and IPC. Running it without a window keeps one writer and lets the desktop
attach on demand. The Android client uses native views and Iroh in place of Pine’s
SSH bridge. It has no local agent. A Rust subprocess checks the public key before
forwarding bounded requests over private pipes. The host serialises phone requests
and exposes a projection in src/phone.js. Sending enters Live.startChat and journals
chat.received under the existing PA policy. Desktop IPC remains separate. No message
is retried automatically because an unanswered request could already have run a tool.

The Iroh pipe admits paired devices and prefixes each RPC with the authenticated peer ID, outside the client JSON. Existing device lists keep their
original task and chat scope until the owner enables workspace access for the group.
The encrypted list records that choice. New groups and temporary daemon sessions
include workspace access. The phone projects the same committed scheduled outputs
as the desktop, requests text files individually through the workspace inventory
and requests one event at a time. The event view selects journal fields for
validated reader answers, routing, policy and outcomes. Held content stays out of history and workspace lists. Both clients use the same host check for marking a notification read
or dismissing a widget. Each command must match an executed output of that
type and records at most one acknowledgement. Refresh only reads the resulting
state.

Desktop and Android group automatic continuations by their previous event in
[src/chat-work.js](src/chat-work.js). Workspace clients requesting progress can
read the accepted turn immediately, freeing the serial phone pipe for read-only
refreshes during model calls. Queue commands require a recent PA event in the
selected active thread. Moving a waiting message between queues uses its stored text and checks the
active turn, thread, project and model. Withdrawal and insertion share one journal
transaction. The in-memory steering list changes only after commit.
Source workers remain outside the phone chat interface.
Older clients still wait for the reply. The journal
provides the durable reasons, calls and outcomes. Separate provider detail lives
in a bounded, short-lived cache on the workspace bus so it cannot enter model
history or survive a restart. Only phones with approval access receive arguments
and temporary detail because either can contain private proposed changes.
Raw prompts, approval tokens and owner IPC stay on the Mac.

Both input views use [the timeline](src/timeline.js) to group rounds and decisions.
The Mac projects only selected fields for phone history because full desktop rows
can include commands, private answers and diagnostic data. A separate per-peer
grant allows a one-time read per request of a retained source capture. The host
selects display fields by event topic and never reopens watched paths. Android
renders plain text in a dialog outside the refresh and navigation cache.

[Input conversations](docs/references/android.md#add-context-to-an-input) share the
approval grant because follow-ups can reveal private owner instructions and
proposed changes. The Mac resolves the root again on each request and routes
messages through the desktop command validator. Android scopes the conversation
to one run so the destination of a follow-up stays explicit.

The encrypted device record grants approval access separately per peer, defaulting
to none. Changing a grant restarts the listener. A trusted phone can request one
preview including the held text or tool arguments. A digest of the specific request
identifies the decision. The host resolves it against current pending requests and
uses the existing desktop execution, disclosure and contact checks. The phone cannot
supply an edited plan or a new contact. An interrupted decision is never retried on refresh.

The Android messaging service holds a renewable Iroh subscription alongside ordinary
requests. A separate Rust watch channel delivers task fingerprints, opaque Inbox item identifiers for workspace phones and the latest
active PA reply reference even when chat is busy. Android remembers the most recent
summary per Mac. As in Pine’s desktop notifications, stable IDs group and
retire individual cards. A separate workspace read for new IDs returns action
labels and, only for a reviewer, exact preview references. This costs one extra
round trip per batch and keeps per-device grants out of the shared watch.
Android shortcuts open a fresh review for confirmation because the launcher
activity accepts external intents. The subscription avoids a cloud notification provider and batches changes at
the cost of an ongoing Android service, possible delivery delays during sleep and
no per-event replay. See [notification settings](docs/references/android.md#automatic-refresh-and-notifications).

Desktop Settings → Devices uses the trusted owner IPC command `devices` for begin,
cancel, approve, retry and remove. The QR carries a temporary endpoint ID and a
192-bit random challenge. A separate helper checks the challenge, reports the
authenticated Iroh peer ID and waits for desktop confirmation before returning
the permanent Mac ID. It has no workspace command channel. The host saves a
workspace-bound allowlist under the app home with OS encryption and replaces the
listener when grants change. The temporary CLI grant overrides saved devices for
that session. See [Android setup](docs/references/android.md).

## Scheduled messages and Overview tiles

Adapt Pine’s stable notification identity (see [notifications.ts](../pine/desktop/electron/notifications.ts))
using the operation’s event ID. Keep the content in the local journal to avoid OS previews
and a second delivery queue. All privileged model turns share one tool catalog, built from
the request schemas so Settings can show all tools even with outputs disabled.
The host filters each request by context and policy. Readers stay isolated.
`notify_user` and `notify_draw` have separate [output permissions](README.md#scheduled-and-dreamer).
The host binds the source project, model and applicable job or connection revision. Only an executed operation
can publish. A reply, pending request or old trace cannot populate either surface.

Both tools require a one-line title (120 characters), plain message (4000) and reason.
The latest published update per schedule, thread, Dreamer job or input wins even when approvals arrive out of order.
The first retained publication determines tile order. Dismissal or expiry does not
uncover older versions. Read and dismissal receipts expire with the original event.

Pine’s [browser host](../pine/desktop/electron/browser-host.ts) and
[sandbox setup](../pine/src/sandbox-setup.ts) support general browsing and host
tools. Widgets need neither. The Mac computes bounded views in a disposable
QuickJS WebAssembly runtime, then both clients render the same verified data.
This limits interaction to local view switching but avoids a second browser,
network permissions or executing model code on Android. Verification runs in the
synchronous operation transaction, so a timeout can stall dispatch for up to two
seconds. See [widget limits](docs/dev/invariants.md#overview-widgets).

### Watched edits and progress feedback

The watcher owns edits to a captured external document. Binding a patch to its
triggering input lets the owner keep Sandbox enabled. The model never chooses a
destination path. Checking a patch before approval saves the owner from reviewing
an impossible edit. This lets Proposer infer whether a guessed excerpt occurs
zero, one or multiple times. We accept that disclosure for this tool and keep
source text and filesystem exceptions out of the feedback to prevent injection.
Keep the original under the input retention policy to avoid
copying private file contents into ordinary workspace history. See
[file snapshots](docs/dev/input-flow.md#file-snapshots).

A reader transform uses the existing watched edit permission and approval
executor. A host-bound capture replaces the need to disclose the source to
the proposing agent. A regular Reader can express a complete reordering that
a constrained Jev choice cannot. Only a single replacement string can enter
the owner plan. This duplicates the source in the local operation journal
and reveals a bounded preparation status. We accept those costs to preserve
an exact preview across restart. A general reference to arbitrary reader text
would let other tools send or persist unreviewed content. Keep this route
specific to the same watched file. See [private watched edits](docs/dev/invariants.md#private-watched-edits).

The existing Anticipation run can investigate one open task within its normal
budget. Prior decisions are scoped counts, so a declined proposal can influence
planning without replaying private arguments or training a permission rule.
Use the [outcome report](docs/dev/testing.md) alongside individual reviews.

### Live calendar reads for briefings

Pine's calendar source tracks revisions and leaves recurrences unexpanded. Keep that lifecycle
for polling. For [calendar queries](docs/dev/plugins.md#calendar-queries), reuse the existing
authenticated REPORT and feed GET and expand occurrences locally with ical.js. This costs a
full collection read but works consistently across both transports and avoids exposing the
requested date range to the provider. The existing plugin result and reader boundary keeps
appointment text out of privileged model requests.

## Resuming PA work

Pine's goals, timers and handover inform the separation of the owner's
objective from the event that resumes work. Proposer keeps a bounded
checklist in the existing journal and uses ordinary project edits for
long-lived plans. A second transcript or a separate model judge would add
storage or model calls for every request. The trade-off is that progress
can be stale. Workers get host-recorded action outcomes to verify it.

An explicit approval pause reuses the conversation's single pending review.
A [one-shot event wait](docs/references/approvals.md#waiting-for-a-decision-or-event)
uses the schedule permission and the normal approval record. Background
evaluation checks the condition without spending model turns. This trades
exact timing for restart recovery with no separate scheduler or authority
to execute a stored command.
