# Security invariants

Use these rules to review changes. The [coverage matrix](../SPEC-REVIEW.md) records
the limits of the current prototype. In particular, quarantine shares a plaintext
SQLite journal with operational data. The local owner account and renderer are trusted.

| Boundary             | Rule                                                                                                                                                                                                                                                                                                                                                                                                                                                                                                                                              | Regression to check                                                                                                                                                                                                                           |
| -------------------- | ------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------- | --------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------- |
| Source → event       | Derive trust from the entry point. Keep raw input and rejected replies out of ordinary events, logs, non-reader prompts and error messages. Commit input before advancing its cursor.                                                                                                                                                                                                                                                                                                                                                             | A watched file with a distinctive private name and body exposes neither in event metadata. Redelivery creates no duplicate work.                                                                                                              |
| Reader → proposer    | Supply minimal context. Keep the reader isolated from tools, credentials and workspace access. Validate each domain and reply independently within a finite budget.                                                                                                                                                                                                                                                                                                                                                                               | Malformed answers consume budget. Unknown or Other must never open a free-text channel. Check [batched questions](input-flow.md#batched-questions) for raw text in proposer requests, rejected replies, disclosure replay and changed models. |
| Worker → tool        | Validate actor, scope, output and arguments in host code. Internal writes default to Ask except [bounded Dreamer maintenance](../../README.md#scheduled-and-dreamer). Hide and reject Off without prompting; Allow still requires scope, sandbox and information-flow checks. Connection outputs are agent tool calls gated by a per-connection mode that every privileged role obeys: Off removes and rejects the tool, Ask waits for owner approval, Allow executes immediately once the proposal transaction commits; there is no manual form. | Direct calls and PA requests cannot bypass Off. Disabling a model blocks its pending writes.                                                                                                                                                  |
| Approval → execution | Bind the exact plan and destination. Recheck policy and preconditions at dispatch. A token identifies a plan and grants no owner identity.                                                                                                                                                                                                                                                                                                                                                                                                        | Altered arguments, a stale file or a changed connection cannot reuse an old approval.                                                                                                                                                         |
| Workspace → history  | Restrict managed targets, preserve provenance and record before/after images. Keep worker data separate from executable code and owner controls.                                                                                                                                                                                                                                                                                                                                                                                                  | Restart after a rename records one task. A conflicting edit survives.                                                                                                                                                                         |
| External effects     | Keep historical synthesis separate from live actions. Never blindly retry an uncertain delivery.                                                                                                                                                                                                                                                                                                                                                                                                                                                  | Historical input cannot silently send a reply. Interrupted dispatch requires reconciliation.                                                                                                                                                  |
| Memory and dreaming  | Keep evidence and corrections. Repetition or approval to store a claim cannot turn it into an owner instruction. Bound recurring work and deduplicate scheduled runs.                                                                                                                                                                                                                                                                                                                                                                             | A second run on the same scheduled day cannot duplicate the job. A correction retains attribution. Dreamer model turns are logged tainted and never treated as owner instructions.                                                            |

## Phone decisions

[Original input access](../references/android.md#view-original-inputs) requires its
own grant for the authenticated peer and workspace. Neither approval access nor
a client-supplied flag grants this read. Keep captures out of history responses
even for trusted devices. Reject expired or unsupported events and omit rejected
reader output, credentials and internal capture keys.

Only a paired workspace phone with [approval access](../references/android.md#approve-from-android)
can preview private requests and submit decisions. Resolve the authenticated peer
from the Iroh connection outside the request body. Bind each decision to one current
request and recheck expiry, permissions and file versions on the Mac. Sender decisions
must select a scope offered for that request. Never expose general owner IPC.
Notification intents can select a preview and suggest a confirmation button.
Treat them as untrusted, even on a paired phone. Only a tap inside the fresh
review can submit a decision. Refresh and reconnect
must never resend a decision whose result was lost.

## Information boundary

Two trust zones exist. The **quarantined zone** holds raw external inputs and
unrestricted reader-generated responses. The **privileged zone** holds the Proposer,
PA, scheduled agents, the Dreamer and their shared knowledge, memory and conversation
histories.

> Unrestricted external input or unrestricted reader-generated output must never enter
> a privileged model request unless explicitly released by the owner.

Information leaves quarantine only through these channels, each validated by ordinary
host code rather than another model:

1. A validated single lowercase English dictionary word.
2. A validated structured Jev response.
3. A validated structured SafeType response.
4. An explicitly approved text answer or disclosure.
5. Deliberately exposed and validated source metadata.

Invalid reader responses never enter privileged prompts, conversation histories, tool
results, retry guidance or shared knowledge; corrections are host-authored instructions
that never echo a rejected value. The request serializer carries an explicit
allowlist of model-facing state fields, so state properties added later cannot
enter a privileged request by accident. Once information passes an authorised channel,
privileged agents may use, transform, retain and share it within the configured
permissions — there is no permanent taint tracking. Released information is permitted
for use, but is not guaranteed to be factually correct and does not itself grant
authority to act. The reader may receive context and questions from privileged agents
but has no action tools and no privileged workspace access.

This is the **information boundary**: what privileged agents may receive. The
**action boundary** — registry policy, connection output modes, sandbox and owner
approvals — controls what they may execute. Setting an external output to Allow permits
automatic execution by every privileged agent that has access to that tool; dispatch is
then recorded as policy, not as an owner decision. See the
[isolation tests](../../test/isolation.test.js), which trace randomly generated canaries
through both sides of the boundary.

## Private reader results

[Pipe](../../src/pipe.js) checks offered calls and argument bindings before
dispatch. Workspace inspections, searches and validated Jev or SafeTypes
answers can feed later calls. Bash and nesting are excluded. A missing field,
uncertain answer or approval request stops the chain. An approved inspection
resumes the agent with its result and grants no subsequent action. The final
call follows ordinary validation and policy. See [chain tests](../../test/pipe.test.js).

For `read → email_send.body` with an Ask read, only the host resolves the file.
The agent supplies the envelope. The [executor](../../src/execution.js) stages
the complete body in the local approval plan, outside model history and the trace.
Send must be enabled and always waits for approval in this case. Dispatch checks
the current read scope and exact file text against that plan. This exception
does not cover recipients, arbitrary transforms or other destinations.

The host binds the [pipe summary](../../src/pipe.js) to the operation plan
or held disclosure before computing its approval token. The inspector shows
tool names, bindings, selected source arguments and the step requesting approval.
Private handles and intermediate payloads stay out of the summary. Phone alerts
carry the warning only. Review access is required to inspect the chain.

A [private reader](../../src/reader-pipe.js)
response cannot choose an operation, recipient, address or file. The host
validates the closed response for each destination. Private text lives in
a per-run map. Its HMAC covers the source ID and a fresh slot with a random
run key. Identical text yields different handles, preventing equality probes.
Only another Pipe request for the same eligible input can resolve a handle.
The reference cannot unmask a sender, release text or grant permission.

The owner-only `reader_drafts` table holds email subjects and bodies outside
search, model history, phone views and general snapshots. Desktop shows draft
presence and fetches text in the input detail. Retention deletes drafts with
either source or caller. Treat the journal as local plaintext. See the
[Pipe tests](../../test/reader-pipe.test.js).

## Private watched edits

A `watched_edit` step binds a single current capture or an in-scope search
match to the original watcher. Only the host builds the patch. The Reader can
supply one replacement string, with no path, tool or authority. The exact pair
of strings lives in the local owner approval plan. Keep both out of trace
arguments, model history, search summaries and error feedback. An unchanged
draft, a failed preparation or a pending edit is a finite status visible to
the caller. A signed approval authorizes that specific write only. Recheck the
snapshot, file and watcher before dispatch. Test all three roles and malformed
replies with [the private edit suite](../../test/reader-edit.test.js).

## When expanding a boundary

Trace every entry point, including owner IPC, chat and scheduled jobs. Keep the
[preload](../../desktop/preload.cjs) narrow and check the sender in the
[main process](../../desktop/main.js). Render external content as text and avoid
automatic remote fetches. Keep credentials in host-managed storage.

For a new persistent store, document who can read it, what survives deletion,
how recovery works and how growth is bounded. For a new worker, specify the
minimum readable context, allowed outputs, lifetime and isolation mechanism.
The fixed WebAssembly reader does not establish isolation for arbitrary model code.

Add a failing case for the forbidden outcome using the [testing guide](testing.md).

## Proposer workspace access

The host lists eligible projects, applies the source restriction and checks for
configuration changes across model calls. With Sandbox on, paths must resolve through the managed
inventory or an extra read grant. The owner picker stores up to 32 file identities
in the local journal's `file_grants` table. These workspace-wide grants survive
restarts and event expiry until removed. Each read checks the path, device, inode,
link count and size before decoding the opened file. Model output cannot add grants.

Sandboxed Bash receives a private staged copy of up to 500 documents and 5 MB. The macOS
profile denies by default and allows the system loader, selected utilities and
read access to the copy. No unsandboxed fallback exists. The host limits output,
CPU time and elapsed time. Treat all tool results as untrusted. Edits, writes and
single-file removals use the versioned broker. Resolve Ask for outside against the
selected space at planning and execution. With isolation off, validate the resolved
target through the managed path checks before allowing automatic changes. PA and
Proposer share this rule. Dreamer’s automatic maintenance never grants removal.
Bind removal to file identity and content. Recover only when the original is absent
and the same file is in the operation’s trash directory. Connector drafts require a separate owner decision
and current source, model and destination bindings.

The desktop owner can explicitly disable isolation in the journal's `owner_controls`.
This permits host paths and direct Bash with the app environment, including network
access. Bash can bypass file controls and modify the journal or configuration itself.
Treat this mode as full trust in the input and model. The host checks each tool mode
and binds pending operations to their isolation mode. An Ask inspection pauses the
event. Resume checks its digest, permissions, grants, projects and models and consumes
the approval before dispatch to avoid replay. Results are transient.

# Security invariants

These invariants define the intended security architecture of Proposer.
All contributors and coding agents must preserve them.

## 1. Security zones

The application has two security zones.

### Quarantined zone

Contains externally received, untrusted information, including:

- Incoming emails.
- Calendar inputs.
- Watched file contents and diffs.
- Raw historical inputs.
- Raw reader responses.
- Rejected reader responses.
- Pending, unapproved text and disclosures.

Reader models operate on quarantined information.

Reader models must not have tools that modify application state,
access additional workspace data, execute commands or perform
external actions.

### Privileged zone

Contains the Proposer, Personal Assistant, scheduled workers,
Dreamer and their permitted context and tools.

This zone may contain:

- Direct owner instructions.
- Permitted workspace documents.
- Personal memory and project context.
- Validated reader answers.
- Human-approved text and disclosures.
- Released reusable summaries.
- Permitted historical conversations and tool results.

Privileged models must never receive unreleased quarantined data.

## 2. Permitted boundary crossings

Reader-generated information may cross from quarantine into the
privileged zone only through an explicitly supported release mechanism.

The permitted mechanisms are:

1. A validated single lowercase English dictionary word.
2. A validated Jev (systemone) answer.
3. A validated SafeType answer.
4. An explicitly human-approved text answer.
5. An explicitly human-approved full disclosure.

Host-generated metadata and pseudonyms may also cross where explicitly
permitted by the architecture.

Every release must be enforced by deterministic host validation.

Model compliance with a prompt is not sufficient validation.

No general-purpose free-text reader response may cross automatically.

Rejected reader responses must never cross, including through error
messages, retry instructions, logs replayed into prompts or summaries.

## 3. Meaning of released data

Successfully validated or human-approved information is permitted
within the privileged zone.

It does not require repeated approval merely because it is being
reused by another privileged role.

Existing source, project, model and access restrictions still apply.

Released data is permitted information, not necessarily truthful
information or authorised instructions.

A valid reader answer may be inaccurate or deliberately misleading.

Receiving information does not grant permission to act on it.

Data-release approval and action-execution approval are separate.

## 4. Privileged model requests

All privileged model requests must be constructed from explicitly
permitted data fields.

Do not serialise arbitrary application state, database rows, event
records or reader responses into privileged model requests.

Use explicit allowlists and controlled context construction.

An allowlisted field must not contain nested quarantined data.

This invariant applies to:

- Initial model requests.
- Subsequent turns.
- Tool results.
- Error corrections.
- Conversation reconstruction.
- Scheduled jobs.
- Dreamer evidence.
- Restored and resumed sessions.

Adding a new property to application state must not automatically
make it visible to a privileged model.

## 5. Historical input search

Privileged agents may search quarantined historical inputs.

Search must not release raw matching contents.

Search may return permitted metadata, opaque input identifiers and
previously released summaries.

Privileged agents may investigate returned input identifiers using
the same validated reader mechanisms as current inputs.

Input identifiers must be checked against legitimate search results
and applicable access restrictions.

Search is not a bypass around quarantine.

## 6. Tool permissions

Only deterministic host code decides whether a tool is available
and whether its requested operation may execute.

External output tools use consistent per-connection permissions
across the Proposer, PA, scheduled workers and Dreamer.

- Allow: execute a valid, permitted operation without human approval.
- Ask: require human approval before execution.
- Off: do not permit execution.

Preserve any additional restrictions on internal operations.

Validate permissions during tool selection, staging and execution
as appropriate.

Model-generated claims of authority must not change permissions.

An approval must bind to the specific operation being approved.
Material changes must invalidate or require reconsideration of
that approval.

## 7. Approval invariant

The approval list and background evaluator check pending workspace writes against
their original content digest and, for removals, file identity. A mismatch or
unreadable target closes the operation as a conflict. The journal keeps the old
plan and a fixed feedback message without file contents. Eligible input reviews
resume within their existing turn budget. Only the latest active PA turn can
continue automatically, within the remaining turn budget. A retry goes through
normal planning and permission checks.

At most one outstanding model-requested human approval may exist
per input and its entire event tree. PA messages have separate roots,
so the gate includes every root in the same thread and its descendants.
Commands, staged proposals and
outputs may attach to descendant events at any depth; the gate
resolves the original root input and counts every descendant,
however deep the operation is nested or which related event
initiates the check.

This includes:

- Text answers.
- Full disclosures.
- Workspace inspections.
- Internal proposals.
- External outputs.

Deterministically generated local memory proposals are exempt.
Model-generated memory proposals are not exempt.

No model-callable tool may exploit the deterministic exemption.

Non-approval operations must not consume the approval slot.

Models may continue gathering permitted evidence and performing
permitted non-blocking work while an approval is pending.

The approval state shown to models is derived from the same
gate, so the two cannot disagree, whichever related event the
check is made from.

Enforce this invariant at staging and at any subsequent transition
that creates a new approval requirement.

A single proposal may specify `replaceApproval` with an offered event ID.
When this option is offered, the host appends the cancellation and fresh
approval rules to the active system prompt, including custom prompts.
The host snapshots the pending token before inference, rechecks scope and
token in the staging transaction, and retires the old plan only if the
replacement stages under Ask. A changed decision, failed validation or
unchanged write cannot transfer approval. See [owner controls](../references/approvals.md).

## 8. Tool batching

Multiple independent, permitted tool calls may occur in one model
response.

At most one approval-requiring call may appear in a response.

One approval-requiring call may be combined with non-approval calls.

Approval requirements must be determined by effective host policy,
not by tool names or model interpretation.

Validate the entire batch before consequential execution.

Dependent calls must reference information already returned by
the host, not invented or anticipated results.

External effects must execute only after the staging transaction
has committed.

Terminal calls end the run and must not be batched with other calls.

## 9. Workspace isolation

The sandbox is enabled by default.

Sandboxed workspace tools must not provide access to:

- Quarantine storage.
- Application credentials.
- Private internal databases.
- Unauthorised host files.
- Unauthorised network destinations.

Access to additional files must be explicitly granted and scoped.

New tools, filesystem features or execution mechanisms must not
introduce an alternative route to quarantined information.

Disabling the sandbox is an explicit owner decision and changes
the security assumptions for host access.

## 10. Persistence and replay

Saving data must not change its security classification.

Restarting the application, resuming a run, reconstructing a
conversation or reading historical records must preserve quarantine
and release restrictions.

Pending or rejected disclosures must not become reusable context.

Approvals, permission changes and operation outcomes must be
recorded consistently.

Do not automatically repeat uncertain external operations when doing
so could cause duplicate effects.

## 11. Validation and error handling

Validation failures must fail closed.

Invalid tool calls must not execute.

Return useful host-generated correction guidance describing the
invalid field, expected format and how to correct the request.
Recoverable argument errors receive the same guidance whether the
call arrived singly or batched, and cost one model turn; they
never silently fail the review or execute any part of a batch.

Never include rejected quarantined content in correction guidance.

Corrections spend model turns. New owner messages reset the configured budget.
Automatic continuations, approval decisions, scheduled instructions, reader
answers and tool results cannot reset it. No separate quotas apply to the
number of searches, inspections or proposed actions.

A manual schedule follow-up retains the original conversation and binds new work to the
current schedule revision, including absence. Recheck that binding at execution. Never
rebind a pending action or use the follow-up to restart automatic scheduling.

Invalid requests rejected before reader dispatch must not consume
a reader round.

## 12. Security regression testing

Changes affecting security boundaries must include relevant
regression tests.

Tests should cover both successful permitted data flows and
attempted prohibited flows.

Use unique canary values to verify that unreleased information
does not enter privileged model requests.

Where practical, test the actual serialised outbound HTTP request,
not only mocked model interfaces.

Cover all privileged roles, historical search, reader validation,
approval paths, persistence and workspace tools.

A passing prompt-compliance test is not evidence of an enforced
security boundary.

## 13. Threat model and limitations

The architecture assumes the host application and its deterministic
validation and permission enforcement are trustworthy.

Reader models may be malicious, compromised or influenced by
prompt injection.

Validated reader answers may still be false.

Privileged models may misunderstand evidence or propose incorrect
actions.

Model providers may see the information sent to their respective
model requests. Separate requests do not guarantee provider-side
isolation.

The architecture restricts direct transmission of arbitrary
untrusted content and limits unauthorised tool execution.

It does not guarantee factual accuracy, prevent all malicious
influence or eliminate the risks of unrestricted Allow permissions.

## Overview widgets

Proposer reviews, scheduled runs, follow-ups, Dreamer and PA chat can propose
[notify.draw](../../README.md#scheduled-and-dreamer) and notify.user. Readers cannot.
The catalog is descriptive. The host checks each offered call against current permissions
and binds its project and model to the source event. Follow-ups and batched proposals
resolve their source through journal parents. Only executed operations publish.
The model-facing name is `notify_draw`. A sample call follows.

```json
{
  "title": "Open tasks",
  "message": "Due dates from the project list",
  "columns": 2,
  "rows": 1,
  "expiresAt": "2099-01-01T12:00:00Z",
  "html": "<strong style=\"color:#b9a5ff\">Due</strong>",
  "tabs": ["Today", "Tomorrow"],
  "script": "return html + '<p>' + tab + ' · ' + [3, 2][index] + '</p>'",
  "reason": "Show the requested two-day briefing"
}
```

- Require 1–2 columns, 1–3 rows and a future UTC timestamp with seconds and optional
  three-digit milliseconds. Reject invalid dates. Optional `bars` takes 1–10 items
  with a one-line `label` (48 characters) and a finite nonnegative `value`.
- The [validator](../../src/widgets.js) checks closed arguments, source HTML and
  script syntax before staging. `widgetScript` and `notify.draw` both default to Ask.
  Either Off blocks execution. Recheck the schedule, model, permissions and deadline
  before execution. A rejected or revoked request never runs guest code.
- Use at most 8192 characters each for HTML and the script body. The synchronous
  body receives `html` (default empty), `tab` and zero-based `index`. It must return
  HTML. Omit tabs for one view, or provide 2–5 unique labels up to 24 characters.
  Each view gets a fresh [QuickJS context](../../src/widget-worker.js) with 4 MiB
  heap, 128 KiB stack and no host bindings. The shared interrupt deadline is 150 ms.
  The host stops waiting for the worker after two seconds.
- Parse every result into text and allowed elements. Supported tags are `div`, `span`,
  `p`, `h1`–`h3`, `strong`, `b`, `em`, `i`, `br`, `ul`, `ol`, `li` and `code`.
  Only inline `color` and `background-color` with six-digit hex values are supported.
  Require visible text, at most 8192 characters per view, 160 nodes and 10 levels.
  Scripted views together must fit 64 KiB serialized. Invalid output fails the whole
  operation without replacing the existing widget. Checks cannot verify factual
  accuracy or guarantee that a particular layout looks good.
- Persist the verified tree in the run trace in the execution transaction. Render
  only those nodes in React and Android text spans. Never forward source as widget
  data, execute handlers or load remote resources. Switching tabs needs no host call.
  The local journal retains the proposal and verification result until event expiry.

[Agent actions](../../src/agent-actions.js) bind inspections and proposals to
the host-selected actor, event and project scope. PA and Proposer supply their
own eligibility and write checks. Single and batched inspections share the
approval journal path. A batch rechecks the inspection after earlier work.

[OperationExecutor](../../src/execution.js) stages the complete batch in one
transaction and rechecks external calls at dispatch. On restart it marks
interrupted browser reads failed and other interrupted dispatches uncertain.
Phone cards return after settlement so the model follow-up can run separately.
Desktop decisions wait for that follow-up.

## Suspended requests

An approval wait references the existing decision. An event wait stores one
condition in the approved operation. The host checks the model, thread,
project, remaining budget and permissions when arming and waking. A task
binds the checkbox text including provenance. An input binds a guarded search
match, connection revision, topic and journal position. Historical imports
and result events cannot trigger it. Literal matching runs inside the host.
Only the matching ID reaches the PA. A match is untrusted evidence.

Closing the wait and publishing its continuation share a transaction.
The queued worker checks the binding again. No trigger stores a command.
Model progress and recent owner corrections can outlive a shortened history
window in the retained journal. Neither substitutes for an operation result,
permission check or owner decision.
