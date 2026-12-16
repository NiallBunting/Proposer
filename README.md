# Proposer

A local, event-driven personal assistant. Projects, memory and settings live in files.
Sources emit events; raw input is quarantined before anything else sees it; workers propose;
host code validates and executes; external effects wait for owner approval. The journal records
work and decisions, so a fresh worker can resume from durable state without a conversation.

## Open the desktop app

`npm ci` then `npm start` with Node 24.20 or later, or run `npm run mac` on macOS with Xcode
command line tools to rebuild `dist/Proposer.app` and open it. Development uses temporary storage
and synthetic data: **live connections in either workspace perform real operations.** Only the
active workspace is polled. New personal workspaces start with Memory as the default space:
USER.md, SOUL.md, AGENT.md and MEMORY.md are seeded, sent to model prompts by default, and Memory
itself works like a project page. New installations open the **Sample workspace**; switch to
**My workspace** at the bottom left before configuring your accounts.

## Connect a tool

1. Under **Settings → Active tools**, expand Email, File / Folder Watcher or Calendar. Add a
   connection and give it a distinct display name and description, which the proposer sees. Pin a
   connection to a project to override routing. Set **Polling interval** on the tool's main page
   to change how often all its enabled connections are checked. The defaults are 60 seconds for
   Email and Calendar and 10 for File / Folder Watcher. Existing connections with different
   intervals share the longest one until you save a new value.
2. Enter the endpoint and enable live input when ready. **Test connection** verifies credentials;
   **Check now** polls once. The first check baselines the source without replaying history.
3. **Settings → Proposer → Outputs** chooses Ask, Allow or Off for internal review tasks and
   summaries: Ask creates an exact request in Approvals, Allow performs explicit calls
   immediately, Off hides the form and fails execution. Each connection has its own Tools tab
   with the same three modes for its agent tools (email.send, files.create, folders.create,
   calendar.create): Ask waits in Approvals, Allow runs the validated call straight away and Off
   removes the tool from the agent. Every privileged agent — Proposer, PA, scheduled runs and
   the Dreamer — obeys the same per-connection mode, so an Allow output can execute without a
   separate decision. One-time triggers such as backfilling history live under the
   connection's Triggers tab. Connection outputs exist
   only as agent tool calls. **Settings → System → Prompts** shows the model-backed prompts
   and tool schemas. The fixed WebAssembly reader has no prompt.
4. Mail reads IMAP read-only with an IDLE stream pushing arrivals between interval polls, and
   sends through SMTP. The watcher follows paths under the workspace root to four levels deep; a
   native folder watch accelerates detection and polling remains the baseline, and a scan finding
   more than 25 changes at once is recorded as the baseline instead of queueing approvals. Calendar
   connections are either a CalDAV collection, polled with a REPORT and the only kind that creates
   items, or a read-only iCal feed link, polled with a GET and needing no account.

## Memory

Memory is the default space: unrouted review tasks, PA defaults and schedules land there. The
Memory page works like a project page — file tree, editor, versions, new files and folders.
Four key files are seeded and appended to model prompts by default, cached by content:
USER.md about you, SOUL.md for the assistant's manner, AGENT.md for standing agent instructions
and MEMORY.md for core facts. [Dreamer limits](#scheduled-and-dreamer) apply when Dreamer edits them.
If adding declarations would exceed the MEMORY.md limit, Dreamer records the issue
and asks a connected model to condense the proposed file before applying the maintenance policy. Older PROFILE.md entries stay editable ordinary files. Memory has its own
menu entry and is not repeated among project cards; a project page's cog deletes an old project
once no jobs or approvals target it, keeping journal history. Source inputs can add notes too:
when the reader flags a message as worth remembering, a note is proposed for approval and saved
under `memory/<source folder>/<sender or connection>/<timestamp>.md`.

## PA conversations

Expand an activity row in Chat to inspect a document read, tool request or policy decision.
Review a pending change inline or use **Details** for the full review. After a decision,
open the input number to see the [event and resulting file change](docs/references/approvals.md#read-the-processing-history).
The footer shows the selected project and model access. Task, Note and Schedule insert
command prefixes into the draft. Shift+Enter adds a line.

Each thread keeps its own history and preferred project. With a regular model enabled for chat,
the PA uses Proposer’s function calls and workspace permissions. It can inspect files,
propose one action at a time and answer with `reply`. Model writes still require approval.
Without a model, local commands work:

| Message                                                   | Result                                                    |
| --------------------------------------------------------- | --------------------------------------------------------- |
| `projects`, `tasks`, `tools`, `approvals`                 | List projects, open tasks, enabled tools or pending count |
| `read @memory MEMORY.md`, `read <project> PROJECT.md`     | Read a managed text file, including nested paths          |
| `task Pack a charger`, `done Pack a charger`              | Add a task or complete one unambiguous open task          |
| `note Hotel has a lift`, `remember I prefer a quiet room` | Append a project note or personal memory proposal         |
| `schedule 09:00 Check invoices`                           | Propose a daily schedule for the thread's project         |

### Search earlier inputs

With a regular model enabled, ask “When does my flight leave?” or give a scheduled
job the instruction “Look for football matches and report their dates.” The PA,
Proposer, scheduled jobs and Dreamer can search retained mail, watched file changes
and calendar updates. Search works locally on keywords. Include likely terms such
as the airline or team name if a broad search misses something.

For “Who sent me the email about ordering fish?”, the PA can search for “ordering fish”
and request the captured sender of a matching email. Open **Review disclosure** and
check the input number and destination before choosing **Share answer**. This shares
the address for this review and leaves your allowed contacts unchanged.

Open the input history to inspect the query and matching input numbers. The model
can ask a reader about a match. Dates and other validated answers can come back
directly. For free text, open **Review disclosure** to check the source number,
answer and destination. **Share answer** approves the answer for this review.
**Share as a summary for future searches with these models** also lets other workers
using the same model configuration see that summary when they find the input.
Declining leaves the answer unknown. Sharing grants no permission to act.

## Models

**Settings → General → Model timeout** sets the wait per request for all models.
The default is 20 minutes. Enter 1 to 1,440 whole minutes and click **Save**.
The next request uses the new value. Proposer can retry a timed-out turn once,
so two attempts can take up to twice the configured time.

Enable a regular model with OpenAI-compatible function calling under **Settings → Models**. It automatically runs separate
reader, proposer and PA chats. PA workspace and tools are on, including access to
memory and listed project documents. PA model writes still require approval.
Without a regular model, inputs use the local keyword reader and PA commands stay local.

**Choose a provider you trust with raw inputs.** The reader gets watched text and diffs
or up to 8,000 characters of a mail or calendar input. The provider can see both chats even though
the app keeps their histories separate. The proposer gets a checked English word, arrival
time, owner context and relevant workspace Markdown. Email addresses start hidden;
role usernames such as no-reply@ and support@ stay visible with their domains masked.
Existing dedicated reader connections take precedence.

Set the [maximum proposals per input](docs/references/approvals.md#proposal-limit)
in **Settings → Proposer → General**. The assistant chooses the tools for each input.

For an order email, the proposer can suggest saving the reference and delivery date
and draft a reply if the sender needs an answer. Review each separately in Approvals.
Approving an email sends it through the configured SMTP connection. Approving the
memory note only saves the note. Routine confirmations may need no action.

Under **Settings → Proposer → Inputs**, switch [reader tools](docs/references/approvals.md#reader-tools) on or off individually. All four start enabled.

The proposer calls one reader tool per round, for up to three rounds. Each call requests one text item or up to ten structured answers.

- **Jev** (`systemone`) is preferred when enabled. It receives the original and proposer-supplied context for choices, scores and yes probabilities.
- **SafeTypes** (`safetype`) extracts bounded numbers, dates and timestamps.
- **Ask** (`ask`) requests a sender, summary, exact excerpt or answer to a specific question about the current input or a search match. You approve each answer.
- **Disclosure** (`disclosure`) requests the entire reader input for your approval. Proposer is instructed to avoid it for all questions and reserve it for an explicit request for the complete original.

Use **Inputs → View Proposer chat** to [send a follow-up command](docs/references/approvals.md#view-proposer-chat).
Under **Settings → Workspace**, manage [tool permissions and isolation](docs/references/approvals.md#workspace-tools).
When enabled, the Proposer can request eligible text documents and selected additional files during
automatic review or follow-ups. The configured model provider sees the results.
Sandbox defaults to on. Switching it off lets allowed Bash commands run with your
account's file and network access, including during automatic reviews.

The proposer can finish with a task, a note, a schedule, a workspace change, an enabled
connection output or **No action needed**.
Memory notes always require approval. Each
round allows one correction per invalid regular reader answer. Corrections are batched
and do not use another round. Check **Inputs → Review disclosure** to
[decide what to share](docs/references/approvals.md#share-a-summary-or-excerpt).
A free-form task title requires a separate approval even under Allow.

### Watched files

Open a file change in **Inputs** for the path and modification time. **See more**
shows the diff and complete captured text. The reader gets the same information.
The watcher captures regular UTF-8 files up to 256 KiB, skips symlinks and hidden
subdirectories, and keeps metadata only for hidden, hard-linked, binary or oversized
files. Past events without snapshots cannot supply historical text or a diff.

The first poll saves a private baseline. Each active watcher keeps the latest snapshot
per file in plaintext in the local journal, separate from event history. Removing or
retargeting the connection clears its baseline. Event expiry clears finished event copies.

During the quiet period, each changed file appears in **Inputs** as **Waiting ·
N seconds left**, counting down. Open the event to follow its processing history:
`Waiting`, then `Waited N seconds` once processing starts. Repeated writes to the
same file keep the same event, the connection status counts the wait down and a
newer change restarts the countdown. Set the wait under **Settings → File / Folder
Watcher**; it defaults to 120 seconds and 0 processes changes as soon as they are
detected.

## Scheduled and Dreamer

Choose **Scheduled → New job**, enter instructions and select a project. Turn off **Repeat task**
for one date, or choose daily, weekly, monthly or yearly. Weekly runs use the selected weekdays.
Monthly and yearly runs skip dates that do not exist. **End repeat** includes the chosen day.
Under **Advanced**, choose a time zone and whether each run starts a new chat.
The app checks while running and catches up later the same day. A repeated clock hour runs once.

You can also ask the PA, for example “Schedule a review of my invoices every Monday at 9 am
London time through June 2027, starting a new chat each time.” Review the proposed schedule
before approving it. Use **Edit** on the saved schedule to change, pause or remove it.

After a run, open **View Schedule chat** or **Settings → Dreamer → See last chat** to inspect calls, respond
to requests and send follow-ups. A regular model gets Proposer’s enabled actions and workspace
tools without input-reader questions. The model receives up to six recent turns. Each Dreamer run starts a new chat. All jobs in that run share it. Schedules keep separate histories by saved configuration.
Without a model, a schedule proposes a task under the task policy for single-line instructions
up to 200 characters. Longer instructions need a model.

At the bottom of **Scheduled**, choose **Dreamer → Show more** to enable jobs and open
their latest event reports, **Run now** and **Dreamer settings**. Jobs start disabled. The Enabled tag means at least one job is on.
**Run now** queues every enabled job in the order below, even on repeat clicks. Manual runs
leave automatic schedules unchanged. Nightly jobs start at the first check after local midnight.
Each job yields before the next runs. Proposals awaiting approval stay separate.

| Order | Job | Automatic trigger | Behaviour |
| --- | --- | --- | --- |
| 1 | Assimilation | Nightly and on eligible incoming declarations | Propose owner `Fact:` and `Preference:` messages with source IDs |
| 2 | Consolidation | Nightly | Merge duplicate declarations and retain source IDs |
| 3 | Reflection | Every two local days | Check `Correction: old => new` against an exact recorded declaration |
| 4 | Anticipation | Nightly | Report the first open task in each of up to ten projects without saving predictions |
| 5 | Prioritisation | After a committed change to MEMORY.md or USER.md in Proposer | Flag length limits and older declarations for review |

**Dreamer settings** beside Run now opens **Settings → Dreamer**. Dreamer reads
the four shared files in full, even when your own edits exceed its limits. The USER.md
limit defaults to 1,375 characters. The MEMORY.md limit defaults to 2,200 characters
per file for MEMORY.md, AGENT.md and SOUL.md. Dreamer must fit the entire result within
the limit, including unchanged text. Oversized writes are rejected without clipping.

**Maintain memory** defaults to Allow for MEMORY.md and USER.md only, including model
edits and condensed drafts. Choose Ask to review each change or Off to stop maintenance.
Disabled workspace tools stay disabled. AGENT.md, SOUL.md and other files follow the normal Edit and Write
permissions. Inspect or restore earlier versions in Memory.

Private notes live under `dreamer/` inside the **Personal memory** workspace, and the
versioned session record for each job lands in `dreamer/dreams/`. These files persist
independently of chat retention. Dreamer can write private notes without approval,
including in new subfolders; `dreamer/dreams/` is reserved for session records. Turning off
workspace tools or the relevant write or edit tool blocks model changes. The owner-editable
persona is the **Agent prompt** setting under **Settings → Dreamer**, opened in a small
editor with Save and Discard.

**Review PA conversations** is off by default. When enabled, the chat model can review up to
16 recent PA turns across threads (including archived threads, up to 1,200 characters per side)
and up to eight checked answers from each of 12 recent Proposer interviews. Model and source
checks still apply. Free-text answers require permission to reuse them. The feed excludes raw
inputs and pending disclosures. Treat replies and inferred preferences as unverified.
One model proposal can be made per job. When the slot is free, the local rules above run,
including declaration and correction scans of up to 500 owner messages when review is enabled.

## Reviewing actions

Inputs shows every event with its tainted answers, proposer decisions and policy gates. Each
approval binds one exact plan: file, base hash and proposed contents. Execution rechecks policy,
permissions and file state; a changed base or connection invalidates older approvals. Approved
workspace writes keep before/after versions with the event and actor.

## Events, storage and testing

`config/policy.json` holds routing defaults, application preferences and internal permissions.
`config/schedules.json` stores dreamer skips. `config/jobs.json` stores recurring tasks.
`config/connections.json` holds connection settings and credential references. These are versioned
on UI save. Use the UI for secret entry; keys and passwords are encrypted with Electron
safeStorage in `config/credentials.json` and excluded from version history.

Run `npm test` for the Node suite, `npm run smoke` to drive the real Electron workflow against
temporary storage, `npm run protocols` to check connectors against loopback servers and
`npm run reader` after WAT changes. The isolated CLI exercise in
[docs/dev/testing.md](docs/dev/testing.md) walks one flight fixture from receive to approval.
Contributor internals live in [docs/dev](docs/dev) and the coverage matrix in
[docs/SPEC-REVIEW.md](docs/SPEC-REVIEW.md).
