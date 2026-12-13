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
   The proposer asks for a topic, relevance and intent before [routing](../../src/routing.js).
   An abstention can stop the flow before a project is chosen. Policy checks each question
   before dispatch. [The guard](../../src/guard.js) validates the encoded answer against
   the original domain. The final reader choice refers to a fixed host proposal.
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
and per-source cursors. A new connection baselines existing items. For a routing
problem, check the source pin, then the validated hint and owner description against
project files, then the fallback project. Inspect the recorded reason in Inputs.

An incoming item can lead to a review task. Sending mail, creating a calendar item
or writing to a connected folder uses a separate live operation and approval path.
See [security invariants](invariants.md) before changing either executor.
