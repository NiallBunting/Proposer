# Security invariants

Use these rules to review changes. The [coverage matrix](../SPEC-REVIEW.md) records
the limits of the current prototype. In particular, quarantine shares a plaintext
SQLite journal with operational data. The local owner account and renderer are trusted.

| Boundary             | Rule                                                                                                                                                                                                                                                                                                                                                                                                 | Regression to check                                                                                                                                                                                                                           |
| -------------------- | ---------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------- | --------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------- |
| Source → event       | Derive trust from the entry point. Keep raw input and rejected replies out of ordinary events, logs, non-reader prompts and error messages. Commit input before advancing its cursor.                                                                                                                                                                                                                | A watched file with a distinctive private name and body exposes neither in event metadata. Redelivery creates no duplicate work.                                                                                                              |
| Reader → proposer    | Supply minimal context. Keep the reader isolated from tools, credentials and workspace access. Validate each domain and reply independently within a finite budget.                                                                                                                                                                                                                                  | Malformed answers consume budget. Unknown or Other must never open a free-text channel. Check [batched questions](input-flow.md#batched-questions) for raw text in proposer requests, rejected replies, disclosure replay and changed models. |
| Worker → tool        | Validate actor, scope, output and arguments in host code. Internal writes default to Ask except [bounded Dreamer maintenance](../../README.md#scheduled-and-dreamer). Hide and reject Off without prompting; Allow still requires scope, sandbox and information-flow checks. Connection outputs are agent tool calls gated by a per-connection mode: Ask waits for owner approval, Allow can execute a PA call immediately, Proposer still needs approval, Off removes the tool; there is no manual form. | Direct calls and PA requests cannot bypass Off. Disabling a model blocks its pending writes.                                                                                                                                                  |
| Approval → execution | Bind the exact plan and destination. Recheck policy and preconditions at dispatch. A token identifies a plan and grants no owner identity.                                                                                                                                                                                                                                                           | Altered arguments, a stale file or a changed connection cannot reuse an old approval.                                                                                                                                                         |
| Workspace → history  | Restrict managed targets, preserve provenance and record before/after images. Keep worker data separate from executable code and owner controls.                                                                                                                                                                                                                                                     | Restart after a rename records one task. A conflicting edit survives.                                                                                                                                                                         |
| External effects     | Keep historical synthesis separate from live actions. Never blindly retry an uncertain delivery.                                                                                                                                                                                                                                                                                                     | Historical input cannot silently send a reply. Interrupted dispatch requires reconciliation.                                                                                                                                                  |
| Memory and dreaming  | Keep evidence and corrections. Repetition or approval to store a claim cannot turn it into an owner instruction. Bound recurring work and deduplicate scheduled runs.                                                                                                                                                                                                                                | A second run on the same scheduled day cannot duplicate the job. A correction retains attribution. Dreamer model turns are logged tainted and never treated as owner instructions.                                                            |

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
