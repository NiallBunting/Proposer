# Architecture review and first implementation

## Dreamer memory and conversations

[Dreamer](README.md#scheduled-and-dreamer) adapts Pine’s private notes and shared profile.
A journal run ID groups jobs and follow-ups. Earlier model conclusions can otherwise become
self-reinforcing instructions across nights. The host supplies recent PA turns and checked
interview answers under the review switch, preserving source and model boundaries. A separate
versioned session record keeps the single model action available for useful memory changes.
The host owns the report path and the owner controls the persona.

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

## Smallest useful slice

A synthetic request to confirm a flight produces the task “Confirm the flight booking if possible”. An already-confirmed flight remains a review item. The rules can also handle a cancelled booking. The owner can inspect, deny or approve the change, then see the same task in Markdown and the CLI. A later daily review counts open tasks without promoting their claims. This exercises the authority boundary before introducing model variability. The count is a minimal maintenance example, not semantic consolidation.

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
remain usable. The first reader answer passes a dictionary check before the three
reserved batches. A larger vocabulary improves coverage and increases the information
one answer can convey. Numeric bounds and choices also limit capacity without proving
truth or confidentiality.

Each regular batch can correct failed answers once while preserving its original
question positions. This keeps three adaptive rounds available at a cost of up to
six reader batch requests. Jev uses a single structured System One request per batch.
The owner can release an exact field, passage or generated answer to the proposer.
The host wraps proposed memory text with provenance and chooses the destination. These and free-form task drafts bypass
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

The proposer chooses the question and candidate. The host narrows the response domain before dispatch and checks the original options on return. The reader gets no executable call. The optional reviewer can select a label. A workspace PA has a different contract because task titles and document text can be open-ended. The host lists allowed tools, connections, targets and readable files before the request, validates the returned schema and rechecks permissions. Free-form writes require an exact owner decision even under Allow. See [input flow](docs/dev/input-flow.md).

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

Input triage accepts [batched model responses](docs/dev/input-flow.md): independent information-gathering calls run together, validated whole against current policy before any dispatch, with at most one approval-requiring operation per response. The non-blocking calls execute before that operation, which can pause the review; dependent references to not-yet-returned IDs are rejected. The prompt describes goals and leaves tool selection
to the assistant. Linked child events preserve one operation per event and independent approval decisions. External-output arguments are validated at preflight, so a malformed batch fails before any consequential call, and a single journal transaction keeps staging atomic. The [approval invariant](docs/dev/invariants.md#approval-invariant) is enforced on every transition that creates an approval requirement — including an authorised or evaluating operation rechecked after a permission change — and the approval state shown to models comes from the same gate. The deterministic local fallback's memory note keeps its own memory.requested event and stays exempt; model-generated memory proposals consume the slot like every other approval. Reader calls remain sequential and each consumes a round, so the proposer can use checked answers before choosing an action.

PA chat uses the Proposer function-call loop so tool permissions, reader validation and inspection approvals have a single implementation. A chat starts without an input, so [search](docs/dev/input-flow.md#searching-retained-inputs) must supply a checked ID before a reader call. Chat uses `reply` in place of silent triage completion and keeps its own thread history and approval identity. Native tool calls require a function-capable model and return timing and usage after the response completes.

Chat and Inputs project the same ordered journal into turns. Pine's [chat scrolling](../pine/desktop/src/lib/chat-scroll.ts)
informs the PA view. Inputs keeps the owner's reading position while later entries arrive.
Journal writes schedule a coalesced desktop refresh. Opening a submitted input can therefore
precede completion of the model calls. No second transcript store or model session is needed.
The owner can inspect the source and decide an exact request without adding the source to PA context.

The event viewer keeps its timeline. A temporary dialog reads the same trace with
Proposer request entries included. Each request records tool names and the static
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
