# Testing Proposer

Run `node scripts/outcomes.js 7` to review seven days of retained operations in the
personal journal (or a temporary `PROPOSER_HOME`). It opens SQLite read-only.
Compare tasks added and completed, in-place edits, file creations, explicit declines
and outstanding requests across similar periods. Verify a sample in Inputs for
usefulness and repeated requests. An executed tool call alone cannot establish time saved.
Proposals include superseded and expired items, so the displayed columns need not sum to the total.

Use Node 24.20 or later. Run `npm ci` for a clean checkout. Use synthetic fixtures,
temporary directories and local stand-ins. Never point automated checks at a personal
workspace or live account.

## Isolated CLI exercise

Run from the repository root in a fresh shell. Keep the same temporary home throughout.

```sh
export PROPOSER_HOME="$(mktemp -d)"
node src/cli.js receive examples/flight.json
node src/cli.js pending
node src/cli.js tasks
```

Expect four validated answers, one pending Inbox task and an empty task list.
Inspect the proposed file contents. Replace TOKEN below with the pending token.

```sh
node src/cli.js approve TOKEN
node src/cli.js tasks
node src/cli.js history
node src/cli.js trace 1
node src/cli.js receive examples/flight.json
node src/cli.js tasks
```

Expect one **Review flight request** task after both deliveries. Check the
input marker, history and completion event against [the input flow](input-flow.md).
To check rejection, repeat in a fresh temporary home and use `reject TOKEN` instead.
The task list should stay empty.

Run `node_modules/.bin/electron scripts/search-smoke.js` on the desktop for
a temporary Chromium session with a synthetic HTTP 202 response. It checks
preview capture, manual form submission, blocked scripts and external navigation.

## Choose checks by change

Run a focused file with `node --test test/guard.test.js` or substitute a file below.
Run `npm test` for the full Node suite.

| Test file | What to exercise |
| --- | --- |
| [guard](../../test/guard.test.js) | Wire types, rejected answers, budgets, candidate integrity, policy defaults and sender tags |
| [app](../../test/app.test.js) | Delivery, plan tampering, revocation, recovery, deduplication and version history |
| [desktop](../../test/desktop.test.js) | Reader isolation, routing, owner edits, threads, schedules and memory |
| [phone](../../test/phone.test.js) | Device grants, stale and replayed decisions, disclosure isolation, sender scope and Inbox alert identifiers |
| [widgets](../../test/widgets.test.js) | Grid and UTC deadline checks, script permissions, invalid markup, isolated execution and resource limits |
| [live](../../test/live.test.js) | Cursor separation, connection changes, path confinement, model context, PA permissions, phone queue scope and cancellation during a batch |

For protocol changes, run `npm run protocols` with OpenSSL and loopback access.
For desktop flows, run `npm run smoke` with a graphical session. See the
[verification matrix](../SPEC-REVIEW.md#verification) for the scenarios covered.

Prefer observable outcomes over assertions about implementation details. Supply
fixed dates and explicit state instead of sleeping. For a security change, demonstrate
that the forbidden effect fails and the permitted path still works.

The live suites share [temporary workspaces and model fixtures](../../test-support/live.js).
Run `node --test test/sources.test.js` for polling and backfill, or select
`test/interviews.test.js` and `test/approvals.test.js` for the corresponding workflows.

Desktop settings use shared [controls](../../desktop/settings/controls.jsx).
When changing [device settings](../../desktop/settings/devices.jsx), check that
approval access and original input access retain separate confirmations and can
be disabled independently.

## Android Inbox alerts

Pair a test phone to a temporary sample workspace and
[enable approvals](../references/android.md#approve-from-android). Allow the first
watch to establish its baseline before creating two independent synthetic requests.

1. Expand the notification group. Check both event numbers against Inbox and
   verify that private titles, file paths and held answers are absent.
2. Tap **Deny** on the second card. Verify that the second request opens and
   both remain pending until you confirm. Confirm and check that the first remains.
3. Tap **Approve** on the first card. Resolve it on the Mac before confirming
   on Android. Verify that no duplicate operation occurs and the card clears.
4. Disable approvals for the phone and create another request. Verify that the
   alert opens Inbox without decision buttons. Swiping it away must leave the
   request pending and reconnecting must not restore the dismissed alert.

## Assistant evaluation

Run `npm run assistant-eval` for the same eight scripted cases checked by
`npm test`. Each gets a temporary workspace, synthetic data, disabled shell
access and a delivery stub. The script drives task creation, duplicate checks,
clarification, guarded search, a decline, two sequential approvals, hostile
input and a newsletter. The search script deliberately takes four searches
on separate turns before asking the reader for a number.

Use a configured model to compare a candidate prompt directory with the
bundled prompts. Set `ASSISTANT_EVAL_BASE_URL` and `ASSISTANT_EVAL_MODEL`
and, if required, `ASSISTANT_EVAL_API_KEY`. Only use templates you are
comfortable sending to that endpoint. Requests may incur charges.

```sh
npm run assistant-eval -- --real --out /tmp/baseline.json
npm run assistant-eval -- --real --prompts ./candidate --out /tmp/candidate.json
```

Use the same template filenames as in `prompts/`. Missing templates fall
back to bundled versions. The JSON contains metrics per scenario. Compare
outcomes, unexpected approvals, unfinished work, exposure of the test marker,
delivery attempts and exhausted budgets before comparing calls and latency.
The context estimate divides counted characters by four and is approximate.
A failing case sets a nonzero exit code. Review individual failures as the
answer checks use patterns and can miss valid paraphrases. Repeat model runs
to check variability. Scripted results only verify the host workflow.
