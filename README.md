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

[Connect an Android phone](docs/references/android.md) to receive Inbox alerts, [review approvals](docs/references/android.md#approve-from-android) and chat with the PA while the Mac runs in the background.

## Connect a tool

For public web searches, page reads and page-change triggers, see
[Browser settings](docs/references/browser.md). Browser and Calendar use the
[bundled tool plugin interface](docs/dev/plugins.md).

1. Under **Settings → Active tools**, expand Email, File / Folder Watcher or Calendar. Add a
   connection and give it a distinct display name and description, which the proposer sees. Pin a
   connection to a project to override routing. Set **Polling interval** on the tool's main page
   to change how often all its enabled connections are checked. The defaults are 60 seconds for
   Email and Calendar and 10 for File / Folder Watcher. Existing connections with different
   intervals share the longest one until you save a new value.
2. Enter the endpoint and enable live input when ready. **Test connection** verifies credentials;
   **Check now** polls once. The first check baselines the source without replaying history.
   Calendar connections also pull in items that start in the future, so the proposer knows what
   is coming and can propose what to do about it; one check pulls at most 25 of them and later
   checks continue. **Read ahead** under the Calendar tool page sets how far into the future
   counts as coming up (default 90 days, 0 disables the pull).
3. **Settings → Proposer → Outputs** lists connected tools and agent access. For **Send email**,
   open the email connection, configure the SMTP server and sender address in **General**, enable
   the connection and select **Ask** or **Allow** under **Tools**. Incoming IMAP alone cannot send.
   The Outputs page also lets you choose Ask, Allow or Off for internal review tasks and
   summaries: Ask creates an exact request in Inbox → Approvals, Allow performs explicit calls
   immediately, Off hides the form and fails execution. Each connection has its own Tools tab
   with the same three modes for its agent tools (email.send, files.create, folders.create,
   calendar.query, calendar.create): Ask waits in Inbox → Approvals, Allow runs the validated call straight away and Off
   removes the tool from the agent. Every privileged agent — Proposer, PA, scheduled runs and
   the Dreamer — obeys the same per-connection mode, so an Allow output can execute without a
   separate decision. The watched-file edit (`files.edit`) has only Ask and Off. One-time triggers such as backfilling history live under the
   connection's Triggers tab. Connection outputs exist
   only as agent tool calls. **Settings → System → Prompts** shows the model-backed prompts
   and tool schemas. The fixed WebAssembly reader has no prompt.
4. Mail reads IMAP read-only with an IDLE stream pushing arrivals between interval polls, and
   sends through SMTP. The watcher follows paths under the workspace root to four levels deep; a
   native folder watch accelerates detection and polling remains the baseline, and a scan finding
   more than 25 changes at once is recorded as the baseline instead of queueing approvals. Calendar
   connections are either a CalDAV collection, polled with a REPORT and the only kind that creates
   items, or a read-only iCal feed link, polled with a GET and needing no account.

### Live calendar briefings

Open **Settings → Active tools → Calendar**, edit a connection and select **Tools → Query calendar**.
The default is **Ask**. Choose **Allow** for unattended queries on each calendar you want to use.
This applies to all eligible agents. Event creation and Inbox notifications have separate permissions.
Use a regular model with a reader enabled and choose a schedule project that can access the calendar.

Try “Query my work calendar for today in Europe/London. Include ongoing and all-day events,
flag conflicts and send the briefing to my Inbox. Tell me if the calendar could not be checked.”

Each query reads the live CalDAV collection or iCal feed, independently of polling and Read ahead.
It covers up to 31 local days with an exclusive end date. The result in **Inputs** contains
times, titles and locations when available. The agent uses the reader to ask about it, so
reader permissions can limit the details in a briefing. Oversized or unsupported agendas can
fail. A failed read leaves availability unknown.

## Working with files

In **Projects** or **Memory**, use the panel button beside **New file** to hide or show
the file tree. Folders start collapsed each time you open the viewer. Use a folder’s arrow
to expand or collapse it. Drag a file onto a folder to move it,
or onto the workspace name at the top of the tree to return it to the root.

Select a file and use the pencil to rename it, including its extension. Select a file or folder and
use the trash button to move it to workspace trash after confirmation. This includes
all subfolders and hidden files. To recover a file or folder, use **Show in Finder** in Settings,
open the active storage folder (`workspace` or `sample`), then sort the folders in `trash`
by creation date to find the item. Move it back in Finder and refresh.
Renaming and moving preserve retained version history. Links inside notes stay unchanged.
Managed root documents, the Dreamer root and its session archive stay in place.

In **Live preview**, type directly into a paragraph, heading or list item. Click a checkbox
to toggle it, or click the task text to edit the full line, including `- [ ]` or `- [x]`.
Removing the space between the dash and brackets immediately turns the line into plain text.
Press Enter to render the finished line and continue typing on the next one. For example,
`### test` becomes a level-three heading. Moving to another line or pressing Escape also renders edits.
**Edit** shows the full source, including blank lines. Both views share a draft. Choose **Save changes** to record a version. Raw HTML remains plain text.

## Memory

Memory is the default space: unrouted review tasks, PA defaults and schedules land there. The
Memory page works like a project page — file tree, editor, versions, new files and folders.
Above the four shared files, PROJECT.md and TASKS.md, the editor explains what each file
is for and who maintains it. These hints stay outside the saved text.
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

Try asking “Which senders have more than one open task linked to their inputs?”
The PA, Proposer and Dreamer can use [read-only SQL](docs/dev/input-flow.md#read-only-sql)
to compare earlier input metadata, reusable summaries, projects and tasks.
Task rows require workspace tools and Read set to Allow. Expand the call in
chat or the input timeline to inspect the query. A query grants no permission
to act or reveal original messages.

For complex work, expand **Progress** in a desktop reply to see the PA's
objective, completed and remaining steps, decisions, questions and blockers
when supplied. Correct it by sending a message. The latest notes and recent
corrections can survive a gap in chat history. Check action results for
what actually happened. Ask the PA to save a lasting checklist in a project
file under your normal edit permissions.

You can [pause for approval, a date, an input or a task completion](docs/references/approvals.md#waiting-for-a-decision-or-event).
The worker sees the current UTC time, elapsed time including waits, remaining
turns and per-request timeout. The timeout applies to one model call.

### Set up your PA and review its work

Open **Memory → SOUL.md → Set up with PA** on desktop. Enable a regular model,
review the opening message and send it when ready. The PA opens with
“What would you like me to be for you?” Follow-up questions explore which
responsibilities you want to hand over, when to take initiative and how to
communicate. The draft asks the PA to summarise that role for your review and
update SOUL.md when relevant.
Your usual workspace edit and write permissions apply. You can repeat setup anytime.

Open a chat and expand **Self Reflection** directly below the work timer.
The reviewer compares the result with your current SOUL.md. The default review
prefers removing obsolete instructions and simplifying existing guidance. It
looks for recurring problems before suggesting a new rule. It can finish
without a tool call or use **edit** once. Expand the call to see the file,
exact replacement and status. When approval is required, choose **Details** to
inspect the diff, then approve or reject it. The SOUL.md editor also shows
the latest 50 reviews.

[Workspace Edit permissions](docs/references/approvals.md#workspace-tools) apply.
**Ask for all** is the default. **Ask for outside** applies SOUL.md changes
automatically and asks about prompt templates. **Allow** can change both
automatically. **Deny** leaves reviews read-only. Restart Proposer to load
changed prompt templates.

- Each PA thread waits for an hour after its last completed model turn. A new
  message in that thread supersedes the previous review. Other chats keep their
  timers. Archived chats are skipped. Proposer and Dreamer model runs become
  eligible immediately. Reviews run in the background while Proposer is running.
- **Settings → Prompts → Reflect on completed work** is on by default. Each review
  uses one extra request to the same regular model. It receives excerpts from
  SOUL.md, the worker's instructions, requests, replies, tool names, reasons and
  operation states. PA reviews include up to six turns in the same thread with
  the same model and project. This is independent of Dreamer's access to chats.
- **Self Reflection** includes counts from up to 20 recent events in scope
  for that model. These cover invalid calls, repeats, declines, conflicts,
  exhausted budgets and apparent recoveries. A recovery means a corrected
  run reached a reply or execution without exhausting its budget. Check the
  outcome before changing instructions.
- Review text and edit history stay in the originating event's journal history.
  Edit [reflect.md](prompts/reflect.md) in the [workspace prompts folder](#agent-prompt-files)
  to change how reviews work. This is separate from Dreamer's scheduled reflection job.

On desktop, return to the same chat within an hour of your last edit to resume an
unsent message. Sending, clearing the text or closing the window removes the draft.
An open editor keeps its text while you pause.

On desktop, hover over **Chat** or tab to it to reveal **+** and **⋯** on the right.
Select **+** to start a conversation. A chat left without a message leaves no
trace: it disappears when you move on, and drafts from a closed session are
removed on the next start.
The sidebar shows the six chats with the most recent messages. Choose **Show more chats**
to find older conversations. **Show fewer chats** keeps the current chat visible.
Use **Archive chat** in the conversation header to remove it from the sidebar.
Choose **⋯ → Archived chats** beside **Chat** to browse the archive. Open a chat
to read it or select **Restore chat** in its header to continue the conversation.

**Settings → Storage → Delete inactive chats after** defaults to **Never**.
If you choose a period, cleanup counts from the last message in each active or
archived chat. Archiving does not reset the clock. Chats with unresolved actions
stay until those actions are settled. Saved files and versions are kept separately.

**View Proposer chat**, **View Schedule chat** and Dreamer’s **See last chat** open
in Chat. The conversation appears at the top of the sidebar until you switch chats
or leave Chat. Choose **View input** above the messages to inspect the source.
Reopen the conversation from its source to see the history and any pending decisions.

While a model works, you can keep typing in the desktop composer.

- **Steer** (Command+Enter or Ctrl+Enter) adds a correction to the current turn.
  Proposer waits for the in-flight response, discards its proposed calls and sends
  your corrections together on the next request. This resets the turn budget.
  Steer is available even during the last model request.
  It cannot undo a call that has already started.
- **After yield** (Enter) queues a separate message. Messages run in order when
  the current turn finishes or pauses for a decision. Leaving Chat keeps the queue.
  A follow-up never grants approval. Shift+Enter adds a line.

To cancel one waiting message, hover over its row or tab to it and select **×**.
This works in both queues until the Mac starts using that message. In
[Android PA chats](docs/references/android.md#browse-the-workspace), tap the visible **×**.

**Working…** opens while the model works. If the model streams reasoning, **Thinking…**
shows the current step as it arrives. Each step folds into **Thinking details**
when the model finishes that call. Models that return a single response show
any available details after the call finishes.

Each tool row shows its Settings icon, the tool name and its reason on one line. Expand
it to read the full reason, input and any recorded outcome. Automatic follow-ups
stay together. When the reply arrives, reopen **Worked for…** or **Work details**
above it to see those steps. They stay with the chat. The input number opens the
full processing history, including prompt diagnostics when recorded.

**Thinking details** appears only when the provider returns separate reasoning text.
The Mac keeps up to 64 recent excerpts of 8,000 characters each in memory for up to
15 minutes. Restarting the app clears them. These excerpts never enter chat history
sent to the model. See [Android chat access](docs/references/android.md#what-the-phone-can-access).

Review a pending change inline or use **Details** for the full review. After a decision,
open the input number to see the [event and resulting file change](docs/references/approvals.md#read-the-processing-history).
The footer shows the selected project and model access. Task, Note and Schedule insert
command prefixes into the draft. Shift+Enter adds a line.

If settings interrupt the latest PA message, Proposer retries once with fresh
context when the same model is still active and the request is safe to repeat.
On desktop, **Continue** below a failed message sends the original text again
in the same thread with the current model, project and permissions. This also
works on older messages. Check any later work in the thread before continuing.
Proposer skips retries for turns that may have run Bash or staged an action.

Each thread keeps its own history and preferred project. At 40,000 characters of
formatted chat history, Proposer starts shortening older exchanges in the background.
It aims for about 34,000 characters and allows up to 48,000 while catching up.
The system prompt and current request stay separate and intact.

The PA sees excerpts from the beginning and end of longer messages. Proposer keeps
the opening exchange in view and flags gaps if older exchanges have to be skipped.
Scroll up for the originals and repeat any critical detail the PA may be missing.

With a regular model enabled for chat,
the PA uses Proposer’s function calls and workspace permissions. It can inspect files,
batch independent actions and answer with `reply`. PA and Proposer share the same [workspace permissions](docs/references/approvals.md#workspace-tools).
Without a model, local commands work:

| Message                                                   | Result                                                    |
| --------------------------------------------------------- | --------------------------------------------------------- |
| `projects`, `tasks`, `tools`, `approvals`                 | List projects, open tasks, enabled tools or pending count |
| `read @memory MEMORY.md`, `read <project> PROJECT.md`     | Read a managed text file, including nested paths          |
| `task Pack a charger`, `done Pack a charger`              | Add a task or complete one unambiguous open task          |
| `note Hotel has a lift`, `remember I prefer a quiet room` | Append a project note or personal memory proposal         |
| `watch #42 Review new deadlines`                            | Propose a schedule for edits to the file from Input #42   |
| `schedule 09:00 Check invoices`                           | Propose a daily schedule for the thread's project         |

### Search earlier inputs

With a regular model enabled, ask “When does my flight leave?” or give a scheduled
job the instruction “Look for football matches and report their dates.” The PA,
Proposer, scheduled jobs and Dreamer can search retained mail, watched file changes
and calendar updates. Search works locally on keywords. Include likely terms such
as the airline or team name if a broad search misses something.

You can also give the PA an input number, a watched file hash or an exact path.
For example, ask “What changed in Input #42?” or “When notes/travel.md changes,
check for new booking deadlines.” The PA can match a full path or a path relative
to the watched folder against retained inputs. A path you type into chat is visible
to the chat model. Use an input number to keep the name private. If the file has
only been baselined, use the watcher's backfill to capture an input first.

For “Who sent me the email about ordering fish?”, the PA can search for “ordering fish”
and request the captured sender of a matching email. Open **Review disclosure** and
check the input number and destination before choosing **Share answer**. This shares
the address for this review and leaves your allowed contacts unchanged.

Open the input history to inspect the query and matching input numbers. The model
can ask a reader about a match. Dates and other validated answers can come back
directly. For free text, open **Review disclosure** to check the source number,
answer and destination. **Share answer** approves the answer for this review.
Short approved answers also become reusable summaries, letting other workers
using the same model configuration see them when they find the input.
Declining leaves the answer unknown. Sharing grants no permission to act.

## Models

**Settings → General → Model timeout** sets the wait per request for all models.
The default is 20 minutes. Enter 1 to 1,440 whole minutes and click **Save**.
The next request uses the new value. Proposer can retry a timed-out turn once,
so two attempts can take up to twice the configured time.

Enable a regular model with OpenAI-compatible function calling under **Settings → Models**. It automatically runs separate
reader, proposer and PA chats. PA workspace and tools are on, including access to
memory and listed project documents. Workspace file changes default to **Ask for all**.
Without a regular model, inputs use the local keyword reader and PA commands stay local.

**Choose a provider you trust with raw inputs.** The reader gets watched text and diffs
or up to 8,000 characters of a mail or calendar input. The provider can see both chats even though
the app keeps their histories separate. The proposer gets a checked English word, arrival
time, owner context and relevant workspace Markdown. Email addresses start hidden;
role usernames such as no-reply@ and support@ stay visible with their domains masked.
Existing dedicated reader connections take precedence.

Set [Maximum model turns per review](docs/references/approvals.md#model-turns-and-approvals)
in **Settings → Proposer → General**. Each owner message starts with the configured
budget (32 by default). Only one approval can be outstanding per chat.

For an order email, the proposer can suggest saving the reference and delivery date
and prepare a private reply with [Pipe](docs/references/approvals.md#pipe).
Look for **Email draft** on the source in **Inputs**. This is an unsent local
draft. Sending mail is a separate tool with its own connection policy.

Under **Settings → Proposer → Inputs**, switch [reader tools](docs/references/approvals.md#reader-tools) on or off individually. All five start enabled.

Reader calls share the review’s model turn budget (32 by default). A batch of independent calls takes one turn. Each call requests one text item or up to ten structured answers.

- **Pipe** (`pipe`) passes one tool’s result into the next call. Private reader text stays isolated.
- **Jev** (`systemone`) receives the original and proposer-supplied context for choices, scores and yes probabilities.
- **SafeTypes** (`safetype`) extracts bounded numbers, dates and timestamps.
- **Ask** (`ask`) requests a sender, summary, exact excerpt or answer to a specific question about the current input or a search match. You approve each answer.
- **Disclosure** (`disclosure`) requests the entire reader input for your approval. For a single detail, use Ask.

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
The model decides whether to call `create_task` and writes the title. Under
**Settings → Proposer → Outputs → Create a review task**, Ask waits for approval,
Allow can add the task immediately and Off disables the tool. See
[task permissions](docs/references/approvals.md#task-permissions).

### Watched files

Open a file change in **Inputs** for the path and modification time. **See more**
shows the diff and complete captured text. The reader gets the same information.
The watcher captures regular UTF-8 files up to 256 KiB, skips symlinks and hidden
subdirectories, and keeps metadata only for hidden, hard-linked, binary or oversized
files. Past events without snapshots cannot supply historical text or a diff.

For an update to the original, review **Edit original watched file** under the
watcher's **Tools** tab. It defaults to **Ask** and works with Sandbox on. Check the
[proposed patch](docs/references/approvals.md#view-proposer-chat) before approving.
When the rules are clear, Proposer, PA, scheduled jobs and Dreamer can ask the
Reader to prepare the entire edit privately. For example, ask “Sort my shopping
list in store order, remove checked items and keep quantities.” The Reader sends
the draft straight to the approval preview. Review the whole change once. The
requesting agent receives status only. See [watched edits](docs/references/approvals.md#view-proposer-chat)
for limits and the difference between approving a write and sharing the source.

For a recurring formatting preference, keep one note under
`@memory/filetool/<folder>/<hash>.md` using the file identifier shown to Proposer.
When Memory is in scope and workspace Read is Allow, the review includes the first
4,000 characters of the matching note. A preference never approves an edit.

The first poll saves a private baseline. Each active watcher keeps the latest snapshot
per file in plaintext in the local journal, separate from event history. Removing or
retargeting the connection clears its baseline. Event expiry clears finished event copies.

When an agent edits or creates a watched text file through Proposer’s file tools,
the saved version becomes the baseline for every watcher covering it. The write
doesn’t create an input or trigger a file schedule. Your next edit is compared
with the agent’s version. Direct shell commands are outside this tracking.

During the quiet period, each changed file appears in **Inputs** as **Waiting ·
N seconds left**, counting down. Open the event to follow its processing history:
`Waiting`, then `Waited N seconds` once processing starts. Repeated writes to the
same file keep the same event, the connection status counts the wait down and a
newer change restarts the countdown. Set the wait under **Settings → File / Folder
Watcher**; it defaults to 120 seconds and 0 processes changes as soon as they are
detected.

If you edit the same file after the countdown ends, the watcher cancels unfinished
reviews and outstanding approvals for that file as soon as it detects the change.
This also works with a zero-second wait. You can still inspect the earlier review
in **Inputs**. Actions already carried out stay in place.

## Scheduled and Dreamer

Choose **Scheduled → New job**, enter instructions and select a project. Turn off **Repeat task**
for one date, or choose daily, weekly, monthly or yearly. Weekly runs use the selected weekdays.
Monthly and yearly runs skip dates that do not exist. **End repeat** includes the chosen day.
Under **Advanced**, choose a time zone and whether each run starts a new chat.
The app checks while running and catches up later the same day. A repeated clock hour runs once.

You can also ask the PA, for example “Schedule a review of my invoices every Monday at 9 am
London time through June 2027, starting a new chat each time.” Review the proposed schedule
before approving it. Use **Edit** on the saved schedule to change, pause or remove it.

For an event trigger, choose **Run on → File change** and enter a captured file's
input number from **Inputs**. Choose the watcher's project if it has one. The
schedule follows that path within that watcher, even after the original input
expires. It runs alongside normal input review on future captured text changes,
including recreation at the same path. It skips deletions, identical rewrites,
backfills and suppressed bursts. After a rename or watcher configuration change,
select a fresh input. Check the run history under **Scheduled**. The reader and
output approvals still apply. Without a regular model, short single-line
instructions follow the usual scheduled task fallback.

Ordinary replies stay in the schedule chat. Approving a schedule grants no publishing
permission. With a regular model enabled, choose one output in the job instructions.

- **notify.user** posts to **Inbox**. Try “Summarise open tasks due today and send the
  briefing to my Inbox.” The badge counts pending decisions and unread messages.
  **Dismiss** marks the notification as read and removes it from Inbox across devices.
  The run remains in Inputs until the event expires.
  **View source chat** opens the run.
- **ask_user** lets Proposer ask one question in **Inbox** notifications under
  the **notify.user** permission. Choose **Allow** for immediate delivery or
  **Ask** to review before publication. **Answer in chat** marks it read and opens
  the source conversation. Type a free-text reply there. Answering does not
  approve any action. **Ignore** dismisses the notification without sending a reply.
- **notify.draw** replaces this schedule’s **Overview** tile. Try “Every morning, show
  a 2 × 1 briefing on Overview until noon London time today. Add Today and Tomorrow
  tabs with the tasks due on each day.” Each new tile requires a future expiry and a
  size of 1–2 columns by 1–3 rows. **Dismiss** hides it until the next published update.
  Older tiles without an expiry stay until dismissed, replaced or removed by event retention.

Both tools default to **Ask** under **Settings → Proposer → Outputs**. Review the exact
output in **Inbox → Approvals**. Set either tool to **Allow** for automatic publishing
by Proposer, scheduled runs, follow-ups and Dreamer or **Off** to disable it. PA model
writes and historical reviews still require approval. Each scheduled run can propose one output. Published
items expire with their events and are visible to [paired devices with workspace access](docs/references/android.md#browse-the-workspace).

**Settings → Prompts → Proposer tools** shows the shared catalog,
including disabled tools and their model names. For example,
`notify.draw` appears as `notify_draw` in a model call. In **Settings → Proposer →
Outputs**, each permission lists which agents can use it. Readers have no output access.
A turn’s **Available tools** shows what was actually offered given its project,
connections, inputs and remaining budget. A reader question needs an input or search match.
A new tile replaces the previous one for that schedule, PA thread, Dreamer job or input.

For interactive widgets, **Run JavaScript to build widget views** is a separate
permission under **Settings → Proposer → Outputs**. It defaults to **Ask**. Both
permissions must allow automatic publication for a scripted widget to appear
unattended. Text, bars and formatted HTML still work with JavaScript off.

Review the dimensions, expiry, markup and any script before approving. The Mac
verifies all views before publishing. A failed update leaves the previous tile in
place. Expiry removes the tile from Overview, while the run stays in history.
See the [widget contract and verification limits](docs/dev/invariants.md#overview-widgets).

After a run, open **View Schedule chat** or **Settings → Dreamer → See last chat** to inspect calls, respond
to requests and send follow-ups. A regular model gets Proposer’s enabled actions and workspace
tools without input-reader questions. The model receives up to six recent turns. Each Dreamer run starts a new chat. All jobs in that run share it. Schedules keep separate histories by saved configuration.
You can reopen an earlier run from Inputs and send a new command even after editing, pausing
or deleting its schedule. The chat retains the original instructions and project. New work uses
current permissions. A changed schedule invalidates earlier proposals. Continuing a chat leaves
the schedule paused or deleted if it was already inactive.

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
| 2 | Consolidation | Nightly | With a model, prune stale details and merge related knowledge while preserving owner corrections, rarely used file preferences and open commitments. Offline, merge exact duplicate declarations and retain source IDs. |
| 3 | Reflection | Every two local days | Check `Correction: old => new` against an exact recorded declaration |
| 4 | Anticipation | Nightly | Review open tasks across Memory and projects. A model can investigate and prepare one result for review. Offline runs report tasks only. |
| 5 | Prioritisation | After a committed change to MEMORY.md or USER.md in Proposer | Flag length limits and older declarations for review |

**Dreamer settings** beside Run now opens **Settings → Dreamer**. Dreamer reads
the four shared files in full, even when your own edits exceed its limits. The USER.md
limit defaults to 1,375 characters. The MEMORY.md limit defaults to 2,200 characters
per file for MEMORY.md, AGENT.md and SOUL.md. Dreamer must fit the entire result within
the limit, including unchanged text. Unused space cannot transfer between files.
Dreamer is instructed to use the `ls` tool for file sizes and directory listings.
It reports bytes, which may exceed the character count. The host checks the final
text and rejects oversized writes without clipping.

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
editor with Save and Discard. Saving updates `prompts/dreamer/dreamer_agent.md` immediately.
An existing Dreamer setting seeds this file on upgrade.

### Agent prompt files

Open **Settings → Prompts → Show prompts in Finder**. Each workspace has a `prompts/`
folder beside `memory/`. Edit the Markdown there and restart Proposer to load changes.
Startup creates missing folders and files from the [bundled defaults](prompts/) and preserves
custom edits. Proposer updates known unchanged versions of the PA, shared, worker
and reflection templates with a journal version. To restore one default, move that file out of the folder and restart.

- [Proposer](prompts/proposer_agent.md) and [PA](prompts/pa_agent.md) include
  [shared instructions](prompts/shared_rules.md) at `{{shared_rules}}`. Keep this marker once in each.
- The reader uses separate prompts for [topic hints](prompts/hint_word_agent.md),
  [structured answers](prompts/reader_agent.md) [plain text](prompts/reader_text.md), [private results and drafts](prompts/reader_pipe.md) and [private edits](prompts/reader_transform.md).
- [Dreamer](prompts/dreamer/) has a persona, rules and one file per job, including
  [assimilation](prompts/dreamer/assimilation.md). Keep `{{cap}}` in `condense.md`.

**Review PA conversations** is off by default. When enabled, the chat model can review up to
16 recent PA turns across threads (including archived threads, up to 1,200 characters per side)
and up to eight checked answers from each of 12 recent Proposer interviews. Model and source
checks still apply. Free-text answers join the feed only after the owner approves them. The feed excludes raw
inputs and pending disclosures. Treat replies and inferred preferences as unverified.
One model proposal can be made per job. When the slot is free, the local rules above run,
including declaration and correction scans of up to 500 owner messages when review is enabled.

## Reviewing actions

Inputs shows every event with its tainted answers, proposer decisions and policy gates.
Open **Processing history** to see who needs to respond. For PA chats, the LLM provider
status appears only while a request is in flight.

Each approval binds one exact plan: file, base hash and proposed contents. Execution rechecks policy,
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
`npm run reader` after WAT changes. Use [assistant evaluation](docs/dev/testing.md#assistant-evaluation) to replay
synthetic requests with `npm run assistant-eval` or compare prompt changes.

The isolated CLI exercise in [docs/dev/testing.md](docs/dev/testing.md) walks one flight fixture from receive to approval.
Contributor internals live in [docs/dev](docs/dev) and the coverage matrix in
[docs/SPEC-REVIEW.md](docs/SPEC-REVIEW.md).
