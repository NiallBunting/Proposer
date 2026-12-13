# Architecture review and first implementation

## Threads and scheduled work in 0.4

The [PA](src/assistant.js) uses thread-scoped history, a bounded document protocol and brokered actions. A thread project is a default, not a capability boundary. Global and inline decisions share the original operation token. Only a workspace-enabled model can request documents and writes. The [proposer router](src/routing.js) matches owner source descriptions and validated hints to project files. The [Dreamer](src/dream.js) dispatches five local jobs using day-specific deduplication and independent processing checkpoints. See the [current coverage review](docs/SPEC-REVIEW.md) for the remaining gaps. Earlier architecture notes below describe the stages of development.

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

Pine's adapter explicitly names Jev and supports named servers. Its yes/no result is a probability, its choice is a named key and its score is an ordered level. Those formats do not cover the full proposed protocol. Proposer adapts Pine’s `src/systemone.ts` choice request for a single fixed question on `POST /v1/systemone`. Each connection uses Proposer’s existing vault and endpoint rules. Earlier records without a provider remain regular chat completions connections.

For §9.4 the owner selects one reviewer per workspace. The offline reader still classifies raw input. The selected reviewer receives the same bounded state through either adapter. Host code checks Jev’s `answers.decision.choice` or ordinary message text against the same exact `review` and `skip` values before rechecking permissions. Failure stops evaluation so another provider never receives the context implicitly. Jev has no chat or workspace role. Further decision types remain open.

1. The host owns the question, option IDs, size limits and expected type. Use Jev-style choice for a fixed vocabulary, candidate IDs and explicit Unknown/Other outcomes. For booleans prefer named choices including abstention. A calibrated threshold and uncertainty interval would be required before accepting probabilities.
2. An ordinary reasoning model can return one constrained JSON value for dates, numbers or selections. Never forward prose, rationale, probability, response headers or provider errors. Parse the provider envelope inside the isolated adapter. Run the same independent validator on its output. Reject unsupported types or abstain.
3. Compare both adapters on the same labelled synthetic messages for abstention, wrong-but-valid actions, malformed output rate, latency and cost before choosing. No live provider was exercised. Remote inference itself discloses the supplied context and requires a separate data-egress decision.

The prototype uses six hint words, four calls, 512 characters per canonical answer, unique bounded multi-selects, finite JS numbers and second-resolution timestamps with explicit offsets. Unknown and Other are reserved outcomes after the hint. Both currently stop processing. Numeric bounds limit magnitude, not precision or channel capacity. Use scaled integers with units for money and cap precision, option entropy and cumulative disclosure across related events before expanding the protocol.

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

Custom schedules use a versioned JSON file and an independent per-run task policy. The scheduler can request only a task for the saved job. Its digest binds pending requests to the job configuration. File edits in Finder bypass the broker. Cleanup preserves event identities for cursor safety and separates file history from chat and input payloads. See [storage and testing](README.md#events-storage-and-testing).
