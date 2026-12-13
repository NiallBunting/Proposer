# Security invariants

Use these rules to review changes. The [coverage matrix](../SPEC-REVIEW.md) records
the limits of the current prototype. In particular, quarantine shares a plaintext
SQLite journal with operational data. The local owner account and renderer are trusted.

| Boundary | Rule | Regression to check |
| --- | --- | --- |
| Source → event | Derive trust from the entry point. Keep raw input and rejected replies out of ordinary events, logs, model prompts and error messages. Commit input before advancing its cursor. | A watched file with a distinctive private name and body exposes neither in event metadata. Redelivery creates no duplicate work. |
| Reader → proposer | Supply minimal context. Keep the reader isolated from tools, credentials and workspace access. Validate answers independently against host-owned choices and a finite budget. | Malformed answers consume budget. Unknown or Other must never open a free-text channel. The current flow abstains. |
| Worker → tool | Validate actor, scope, output and arguments in host code. Default to Ask. Hide and reject Off without prompting. Allow still requires scope, sandbox and information-flow checks. | Direct calls and PA requests cannot bypass Off. Revoking workspace access blocks pending writes. |
| Approval → execution | Bind the exact plan and destination. Recheck policy and preconditions at dispatch. A token identifies a plan and grants no owner identity. | Altered arguments, a stale file or a changed connection cannot reuse an old approval. |
| Workspace → history | Restrict managed targets, preserve provenance and record before/after images. Keep worker data separate from executable code and owner controls. | Restart after a rename records one task. A conflicting edit survives. |
| External effects | Keep historical synthesis separate from live actions. Never blindly retry an uncertain delivery. | Historical input cannot silently send a reply. Interrupted dispatch requires reconciliation. |
| Memory and dreaming | Keep evidence and corrections. Repetition or approval to store a claim cannot turn it into an owner instruction. Bound recurring work and deduplicate scheduled runs. | A second run on the same scheduled day cannot duplicate the job. A correction retains attribution. |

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
