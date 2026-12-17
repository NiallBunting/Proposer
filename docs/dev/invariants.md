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
CPU time and elapsed time. Treat all tool results as untrusted. Edits and writes
use the versioned broker. Connector drafts require a separate owner decision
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

At most one outstanding model-requested human approval may exist
per input and its entire event tree. Commands, staged proposals and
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

Model retries must remain within the configured turn budget.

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
