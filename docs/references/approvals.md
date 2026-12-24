# Review a proposed action

You can also [review and decide on a trusted Android phone](android.md#approve-from-android).

An email asking you to confirm a flight can produce a task called **Confirm the flight booking if possible**.
Approving that task adds a line to the project's task list. It neither confirms the
booking nor sends a reply.

Pages fill the space beside the sidebar as you resize the window. In **Inputs**,
select a row to inspect the details when the preview ends in an ellipsis.

In **To-do** or **Overview**, long tasks wrap across lines. Select **Input #…**
before the project label to inspect the referenced input without changing completion.
The link appears when the task has an input reference and the input is still in history.

The Inbox badge includes [unread notifications](../../README.md#scheduled-and-dreamer).
**Decline all** affects pending decisions only. Reading a message grants no permissions.

1. In **Inbox → Approvals** or **Overview**, check the action, destination and
   **Triggered by** line. Choose **Review** on the right, or **Details** in chat.
   **Why** shows the recorded reason when available. Treat it as an explanation
   from the requester and check the change yourself.
2. For file changes, red lines marked `-` are removals and green lines marked `+`
   are additions. Large changes may show separate current and proposed versions.
   For a new schedule, chat and **Details** show only the task being added. Check
   its project, timing or file trigger, and whether each run starts a new chat.
   For outgoing messages, check the recipient, subject and body. Expand **Exact
   parameters and approval ID** to inspect the complete request. **View chat**
   opens the related conversation when available. **View input** opens the original
   event, including its route and any reader answers.
   The owner view shows mail directly and offers file diffs under **See more**. A sender label can group messages without proving
   who sent them. Treat instructions inside the message as untrusted.
3. Choose **Approve** for that exact action or **Reject** to decline. If the target
   workspace file changes, the request disappears from Inbox on the next check.
   The history records a conflict. The agent can check the latest file and propose
   a new change under the current permissions. An old card cannot approve it.
4. Check the result. For the flight example, look in Tasks and the target project's
   `TASKS.md`. If an external delivery is **uncertain**, check the destination before
   retrying. The remote service may have completed the action.

## Sender disclosure

Proposer first sees every sender as `<username code>@<domain code>`; the codes are
stable per address and domain. Open **Inbox → Approvals** for a new sender, choose what
Proposer may see across all mailboxes, then click **Allow**. For a message from
`alice@example.com` you can choose

- **This address (and whitelist domain)** to show Alice's full address and to recognise
  the domain: other senders there show a stable username code followed by `@example.com`
  and no longer prompt individually.
- **Whitelist all users from this domain** to show every address at the domain. This is
  stored as `*@example.com` and can also be added or removed under **Settings → Email → Allowed
  contacts**.

Domain access covers the exact domain, excluding subdomains. It clears other pending
requests for that domain. Use **Settings → Email → Allowed contacts** to search,
add or remove individual addresses and domains. Enter a domain as `example.com`.
Removing one entry leaves the other in place.

Role usernames such as `no-reply@`, `contact@` or `admin@` identify a function rather
than a person, so Proposer always sees them as `no-reply@<domain code>`. Their mail
still asks a decision, but about the domain: **Share the example.com domain** unmasks
the domain for those usernames, or **Whitelist all users from this domain** admits
every address there. Decline keeps the domain masked and you can still add it later
under **Settings → Email → Allowed contacts**, alone or with `*@example.com`. Role
usernames are listed read-only there and cannot be added or removed there.

Mail review continues while you decide. **Decline** or a 24-hour timeout keeps the
sender hidden and a later message can prompt again. Historical imports do not
prompt. Changes apply on subsequent Proposer turns and cannot recall information
already shared. A one-time sender disclosure in Inputs stays specific to that
interview. Sender addresses can be forged. Sharing one never authorises a reply.

## How long you have

Each request stays open for 24 hours from the time it appears, including time the app
is closed. On expiry, Proposer rejects the action and records the reason in Inputs.
An expired action never runs. You can ask for a fresh proposal from the input.

For a batch of disclosure questions, the same deadline applies to all answers.
Proposer continues automatically with the answers you shared and Unknown for each
unanswered question. It can propose a next step under the usual permissions.

Once review resumes, each request uses the [model timeout](../../README.md#models)
(default 20 minutes). A timeout retries
that turn once with the same answers. Check Inputs for the result.

## Reader tools

Open **Settings → Proposer → Inputs** to control new reader questions across the workspace.
**Ask** handles sender requests, summaries, exact excerpts and specific questions
about the current input or a search result. Ask accepts ordinary questions like
“Can you quote the cancellation deadline?” The reader interprets the wording.
Check quotes against the original before sharing. Ask inherits the previous Text setting.
**Disclosure** requests the whole reader input. Leave it off if you only want
focused answers. Both tools require approval before sharing.
Pending answers still need your decision.

**Jev** controls structured choices, scores and probabilities when a Jev model is
connected. It leaves the separate task reviewer unchanged. **SafeTypes** controls
numeric and calendar questions. The initial one-word hint and input search remain
available independently. **Settings → Prompts → Proposer tools** shows the
[shared catalog](../../README.md#scheduled-and-dreamer), including disabled tools.
For `add_memory`, `add_note`, `complete_task` and `schedule`, Allow skips approval in PA chat.
Proposer still needs approval.
Check **Settings → Proposer → Outputs** for agent access and the turn’s **Available tools**
for what the model could actually call. Readers cannot publish or change the workspace.

## Pipe

**Settings → Proposer → Inputs → Pipe** controls tool chains. For example,
an agent can read a list and pass the text straight into a write request.
An Ask read normally stops the chain. Approving that read lets the agent
see the result.

**Emailing a file takes one approval** when an Ask read feeds the email body
directly. The Mac prepares the complete text privately. Check the source,
recipient, subject and body before approving the send. This read gives the
agent no access to the contents. Even an Allow mailbox waits for this decision.
Rejecting sends nothing. A changed file or revoked read permission blocks delivery.

Look for **Pipe · Untrusted input** in Inbox, Overview and chat on desktop
or Android. Open **Review** or expand the chat request and choose **Inspect pipe**.
Check the steps in order, including which field feeds the next argument. Compare
the step marked **For approval** with the exact change or text below. Steps marked
**Skipped** won’t run when you approve. The warning applies to every pipe,
including workspace reads. Other requests can also use untrusted information.

Proposer, PA chat, Dreamer and scheduled workers can use private reader steps
on the current source or a
permitted input found by search. The configured reader provider sees the source
and instructions. The calling agent receives status or an opaque reference.

- Ask “Prepare a polite reply to Input #42 that acknowledges the complaint.
  Leave it unsent.” Open **Inputs → Email draft** on the original item to read
  and copy the subject and body. Verify the draft against the original. The
  private draft step has no recipient or send action. The draft lives in the local journal and
  expires with the source or requesting event.
- An agent can ask the reader to extract details privately and pass the resulting
  reference into a second Pipe call on the same input. This requires no disclosure
  decision. The reference expires when the run ends or pauses. Use Ask to share
  text with an agent.
- A [watched edit](#view-proposer-chat) still needs the watcher's permission
  and your approval of the exact change.

## Task permissions

**Settings → Proposer → Outputs → Create a review task** controls `create_task` for
Proposer and PA chat. The model chooses the next action and its wording. **Ask**
shows the proposed change in Inbox. **Allow** lets the model add any valid title
to an eligible project's `TASKS.md` without asking. **Off** disables the tool.
Historical inputs still require approval. Inspect saved tasks in To-do and
follow their input references to see the evidence. A task grants no permission
to carry out the action it describes.

The separate **Add a task** setting governs `add_task` and local task commands.
Model-generated `add_task` calls still require approval.

## Share a summary or excerpt

The [proposer](../../README.md#models) can ask any text question, including a request for
the sender, an exact excerpt or a generated explanation. **Share entire input**
releases everything in the displayed reader snapshot. For email this includes the
captured sender and up to 8,000 characters of message text. For watched files it
includes the path, change details, diff and captured file context when available.

In **Inbox → Approvals**, each sharing request names the information requested,
the trigger and the reason or reader question. The answer stays hidden in the list.
Choose **Review** to check the exact text, the receiving model and whether it can
reuse the answer. **View input** opens the source of the text. **View chat** opens
the conversation that requested it, which can be about a different input.
A review can request text from a different input found by search. Check the
source number on the request and the preview. If you meant to share the
triggering email instead, reject the request. **Approve** shares the displayed text. Any file edit follows its own permissions.
**Reject** withholds the answer. **Decline all** declines all pending decisions.

For a whole watched-file input, the desktop shows the path, change, modification
time when available, changes and captured contents. Removed files show their previous
contents. Expand **Exact input to share (JSON)** to check the complete snapshot.

In **Inputs**, open **Review disclosure** and use the button at the top to jump to the
pending decisions.
Compare each answer against the original. A generated answer may be wrong. Check the
destination before sharing. **Share answer** releases only the displayed answer for
this input. **Decline** gives the proposer Unknown. Processing resumes after the final
decision, including after a restart. Changing models invalidates the session.

**Share answer** approves the answer for this review. A short answer (up to 500
characters, without the masked sender address) also becomes a reusable summary,
so the same models can see it again when they find the input. Full disclosures
never become summaries.

While one approval is pending for an input, Proposer can keep gathering permitted
evidence but cannot queue a second decision: held answers, full disclosures,
inspections, internal proposals and Ask outputs each compete for the one
outstanding approval slot. Allow-mode outputs execute without a decision and
never occupy it.

If later evidence changes the recommendation, the agent can replace a pending
action with a revised proposal. In PA chat, ask for a revision in the same thread
when there is just one pending action. Proposer, Dreamer and scheduled work scope
revisions to the same input and its follow-ups. A replacement retires the old
buttons and needs a fresh decision. Check the revised content and destination.
If the action is no longer needed, the agent can withdraw it without executing it. In PA chat, ask to drop the pending request in the same thread. With one eligible request, withdrawal clears the approval from Inbox and leaves the reason in history.
A decision you already made stands. This feature covers proposed changes and
Ask outputs. Reader disclosures and inspections keep their own consent flow.

Sharing does not approve a task, save a memory or make the quote trustworthy. A source
memory note has its own approval in **Inbox → Approvals**. Check its full contents before saving.

Both the PA and Proposer can use `capture_observation` to suggest a lasting fact.
Proposer chooses a dated filename based on the source. To keep a note at a
specific path, ask for a file creation (`write`) or an update (`edit`). Saving
an observation alone does not set up a schedule.

## Read the processing history

In **Inputs**, a moon marks Dreamer runs, a clock marks scheduled tasks and a document marks file changes.
Open an item in **Inputs**. The source and capture time appear first. **Start details**
shows the event metadata. The timeline follows the one-word hint, proposer decisions,
reader answers, policy checks, approvals and execution in order. Question numbers stay
the same when an invalid answer gets a correction attempt.

In Proposer chat, expand **Available tools** to see the names behind the count for each model request.

In Processing history and Proposer chat, check the bottom for the current wait.
A request can be waiting for a reader, a correction or your sharing decision.
“No reply recorded” means the journal has a request but no matching reader entry
after review moved on. The reserved answers start as Unknown, so that value alone
cannot tell you whether Jev responded. A recorded answer that passes format checks
can still be factually wrong. Rejected answers stay private. A failed request may
show a timeout, connection problem or HTTP status without the provider’s raw error.

For file changes, the Watcher row counts down with the Inputs list. Once processing
starts, the same row shows how long the input waited.

Expand **More details** to see question definitions, checked replies, tool calls or
validation errors. A proposer can give a short reason for its decision. Raw rejected
replies and private model reasoning stay out of the timeline. A valid answer can still
be incorrect. Earlier events can only show details that were originally recorded.

When a tool call fails validation, the model can correct it within the remaining
turns. If the PA reaches its turn limit on a rejected call, the chat reply includes
the last correction. Check the proposed path before approving a corrected write.
Widget corrections identify the failing grid, UTC deadline, markup, script
syntax, tab or chart rule. Script execution still waits for permission. A
rendering failure appears in history with guidance for simplifying the widget.

For a Markdown note, include the extension in the request, for example
`@memory/filetool/obsidian/<hash>.md`.

In desktop **Processing history**, the first card for an action shows its recorded
arguments, including the proposed body and path for a memory note. In history
and chat activity, **Requested edit** compares the matched excerpt with its
replacement. Red lines (−) are removed and green lines (+) are added. Stronger
shading highlights changed words and spacing on desktop and Android. Large
edits may show only line colours.

Use **Show more above** or **Show more below** to reveal up to ten more lines
at a time. The buttons disappear when you reach the end of the available text.
An excerpt only includes the text supplied with the edit. For workspace edits,
open **Details** to see the surrounding file. Saved input diffs use the captured
file, even if the file has changed since then.

Expand **Exact arguments** to check the original strings. Expand **Tool
arguments** on later steps to check the same request. **Change applied** shows
the saved diff when a file version is available. For a separate proposal in the
same turn, select **View proposal** to follow its own history.

Select an underlined path to open the current file in Memory or Projects. The
file may have changed since that step. New notes have a preview before approval
and become clickable once the file exists. A missing or moved file can still
have a saved diff. Host paths outside the workspace have no editor link.

For a Bash request, **Proposer** explains why it wants to run the command.
After execution, **Workspace** shows a short command preview and the exit status,
for example `ls notes · Bash exit 0`. Expand **More details** for the project,
full command and combined standard output and error, with line breaks preserved.
A silent command shows **No output**. A tool failure shows **Error**.

The local journal keeps up to 16,000 characters of Bash output. This can include
sensitive file contents, especially with host access enabled. Earlier status-only
entries have no saved output.

### View Proposer chat

For scheduled work, open **View Schedule chat** on the run or **Settings → Dreamer → See last chat**.
These conversations support follow-ups and inline decisions. See [Scheduled and Dreamer](../../README.md#scheduled-and-dreamer).

Select **View Proposer chat** on an incoming event to follow its review as a conversation.
Open **Work details** or **Worked for…** and expand a tool call to inspect its arguments. In source chats,
expand **System prompt** or **Input message** to see the instructions or input introduction.
For email the introduction records the sender as shown to the model at that time, including
any masking, and the reader hint. The context lists available fields, projects and workspace
document names. It excludes raw source text and document contents. On watched files,
**Local file reference** shows the watcher’s SHA-256 hash of the relative path. This hash
stays local and is separate from the model request. Older events may lack input records.
Historical sender visibility is never inferred from today’s permissions.
Rule-based processing has no model prompt.

For a watched text file, you can ask Proposer to update the file that triggered the
review. The `watched_edit` step in Pipe accepts
one exact excerpt and its replacement for the current Markdown, TXT or CSV input.
It also accepts a single transform instruction for the current file or a watched
file found through input search. This works with Sandbox on. Choose Ask or Off
under the connection’s Tools tab.

With a transform, the regular Reader receives the captured document and the
requested rules. It has no tools. The host sends the proposed replacement
straight to your approval preview. Check the original input number and the
whole diff, including deletions. A phone needs both approvals and original
input access for these requests. Approving writes to that file only. It grants
no disclosure to the requesting agent. Unchanged drafts need no approval.
This route requires nonempty source text up to 65,536 characters and a complete
Reader response within 16,000 characters including JSON formatting.

For a direct patch, the proposing agent already knows the excerpt to change.
On desktop and Android, **Requested edit** shows removed lines in red (−) and
added lines in green (+). This compares the proposed excerpts only. Open **Exact
arguments** to check both strings. The watcher location can be a folder. Check
**View input** for the original path (requires original input access on Android).
Sharing text with the agent and approving a patch are separate decisions.
Before asking you, Proposer checks that the file is unchanged, the excerpt
matches exactly once and the result fits within 256 KiB. It also checks that
new files and folders have an unused name in a watched folder. The timeline
shows failed checks. The agent gets the rule and can correct the proposal
without receiving the original file text. The host checks again at execution
because the file can change while you decide.
For a missing match, check spaces, punctuation and line breaks in `before`.
For multiple matches, include enough unchanged text on both sides of the edit
to identify one occurrence. A corrected edit needs fresh approval. The original capture is
available until input expiry. The watcher does not create a backup in your folder.

Separately, when Sandbox is off and workspace edits are enabled, Proposer can pass the
current file’s HMAC to `edit` in place of a path. This works even when the watcher
shows a relative name. The local file reference above is a different value.
The edit must match one exact passage. Normal Edit permissions apply. With Ask,
check the resolved path and proposed change before approving. Removed files and
files without captured text are ineligible.

You can respond to pending requests inline. **View input** opens the timeline above
the chat. Switching away removes the temporary sidebar entry. Opening it creates
no PA thread and runs no tools. The journal follows the event’s retention settings.
See [desktop chat](../../README.md#pa-conversations) for steering and queued messages.

With a regular model enabled, type a follow-up and press **Send** or Enter.
For example, “Find the booking in my trip notes and propose adding the new date.”
Shift+Enter inserts a line. Each command belongs to this input and has its own
tool calls, answer and decisions. A command can inspect documents, ask the reader
more questions and propose one change. Send another command for further work.
Earlier decisions and approved answers can inform a follow-up. Pending disclosures
remain private until you share them.

Proposer can request task creation or completion, notes, schedules, workspace edits
and enabled email, calendar or file outputs. Off removes the relevant tool. Review
the exact destination and content before approving. A command never approves its
own change. Proposer, PA, scheduled agents and the Dreamer all obey the connection
mode, so an Allow output can run without a separate decision.

### Workspace tools

Changing a workspace tool, task, note, schedule, notification or widget permission
while the model is answering keeps the conversation running. The host checks
the latest mode before acting. If you disable a tool, the model can continue
with the remaining tools. A newly enabled tool must appear in a fresh model
request before it can be used. Changes to the model, connection, sandbox or
file grants can still stop a turn.

Open **Settings → Workspace**. PA chat and Proposer use the same permissions.
Set **edit**, **write** and **rm** independently. To allow local edits while
reviewing removals, set edit and write to **Ask for outside** and leave rm on
**Ask for all**.

| Setting | Effect |
| --- | --- |
| Deny | Hide and block the tool. |
| Ask for all (default) | Review each change in Inbox → Approvals or chat. Existing Ask settings keep this behaviour. |
| Ask for outside | Automatically change files in the selected project or Memory. Other destinations require approval and Sandbox off. |
| Allow | Automatically make any change permitted by Sandbox and scope, including in PA chat. |

[Self Reflection](../../README.md#set-up-your-pa-and-review-its-work) can use
**edit** on SOUL.md and on specific templates that the worker received.
The host maps these templates under `@prompts` even with Sandbox on.
**Ask for outside** requires approval for templates and allows SOUL.md edits.
**Allow** applies both automatically, affecting future behaviour. Template changes
load after restart. You can inspect and decide pending edits under the chat timer.

The boundary for ordinary workspace calls is the project or Memory named in the call. A sibling project,
a path through a symbolic link, or a granted extra file does not inherit automatic
write access. Historical reviews still require approval. [Dreamer’s exceptions](../../README.md#scheduled-and-dreamer)
for private notes and profile maintenance apply to edit and write only.

Inspection tools retain **Deny**, **Ask** and **Allow**. The model receives inspection results. Tools can overlap. For example,
denying read still lets grep and Bash see text if enabled. The
[standard model context](../../README.md#models) is independent of these settings.

Before asking for approval, the host checks file and folder metadata, including
search roots, file sizes and individual file grants. A missing target or an
oversized Bash staging set returns a correction to the agent. This can reveal
whether a proposed path is usable. The check does not return file contents,
run commands or grant access. Execution repeats the checks in case the target
changed while you were deciding. Sandboxed Bash can stage up to 500 files
totalling 5,000,000 bytes.

**Sandbox is on by default.** It limits tools to eligible projects and granted
files. Unpinned inputs can use all projects and personal memory. On macOS,
sandboxed Bash runs selected utilities on a temporary read-only copy with
no network or persistent writes.

**Turning Sandbox off** keeps your permission choices and runs tools with your
account's access. Paths can point outside the project. Bash runs directly in
the live project and can use the network, access credentials, and read or change
files even if the corresponding file tools are denied. This includes automatic
reviews of untrusted inputs. Use Ask or Deny for Bash if you want to review or
prevent that access. Turning Sandbox back on affects future calls.

- **ls** shows a file’s size in bytes (like `wc -c`) or lists a folder’s contents
  with file sizes. **find** matches part of a path. **grep** searches literal
  text. **read** opens a text file. **bash** runs a shell command.
- **edit** replaces one exact match. **write** creates or replaces a text document
  in an existing folder.
- **rm** moves one existing text file of up to 500 KB to workspace trash on the
  same volume. It skips folders, linked files and protected documents such as
  TASKS.md and USER.md. To recover a file, find its original name under
  `trash/<operation token>/` in the workspace and move it back. The journal keeps
  the prior text with the operation until event expiry.
- **Add files** grants read-only access to up to 32 individual text files of up to
  500 KB each. These are available across inputs as `@extra`. Pick only files you
  want the model to see. Hidden files, links and Proposer's private storage are
  excluded. Use **Remove access** to revoke a grant. If your editor replaces a file,
  select it again. Revocation cannot retract information already sent to a provider.

## Why was there no approval?

**No action needed** means the proposer finished without requesting a change. Open the
input for its reason. **Review failed** means the model request or tool call failed.
Check the configured endpoint and its support for function calling.

Check the relevant [output setting](../../README.md#connect-a-tool). **Ask** is the
default. **Allow** can run a new request immediately. **Off** blocks the operation.
[Dreamer maintenance](../../README.md#scheduled-and-dreamer) defaults to Allow for MEMORY.md
and USER.md. Set **Settings → Dreamer → Maintain memory** to Ask to review those changes.
PA workspace changes follow the [workspace settings](#workspace-tools). An input can also produce no proposal if the reader cannot classify it.

To stop outgoing actions, set the relevant outputs to **Off** and save. Pausing
input polling alone leaves outputs available. Live connections can act on real
accounts even in the sample workspace.

## Retry a failed review

Open **Inputs**, select the input tagged **Error** and find the red **Error** box in processing history.
Choose **Error details** to see
the exception type, a safe message and any captured tool names and arguments.
Treat these as untrusted model output. A connection failure may have no call.
Older failures have no saved details.

Choose **Retry review** to ask Proposer for a fresh decision on the same input.
Previous attempts remain visible. Current permissions and normal approval rules
apply. Independent information-gathering calls may be combined in one response, but
at most one approval-requiring call may be submitted per response. Responses with
invalid calls usually receive one automatic correction before the review fails; the
processing history shows that guidance.
Retry is unavailable after the original expires or when an operation already exists.
Resolve any outstanding approval or uncertain delivery separately.

## Model turns and approvals

Set **Maximum model turns per review** under **Settings → Proposer → General**.
The default is 32 and the range is 1–100. Each new message you send, including
a steering correction or input follow-up, starts a fresh budget. Wording such
as “finish” has no special effect. Automatic continuations and approval resumes
use the turns left. Waiting for you spends no turns.

Each response costs one turn, even when it contains several independent calls.
Searches, inspections and proposed actions have no separate count limits.
Tool permissions, argument validation and privacy rules still apply.

Each PA thread or input conversation can have one outstanding model approval.
For example, if a draft email is waiting for approval and you ask for a calendar
change that also needs approval, the PA can wait. Once you decide, it can plan
the calendar change using the latest information. Each change needs its own
decision. A newer message supersedes a waiting follow-up. Other chats remain
independent. You can still revise or withdraw the pending proposal.

### Waiting for a decision or event

If work depends on your decision, `wait_for_approval` pauses the worker until
the outstanding review ends. It creates no second proposal. The worker sees
the recorded result when it resumes. If nothing depends on the decision, it
can finish immediately.

In PA chat you can also ask to resume once on a specific event. Review the
condition before approving `wait_for_event`. Turning off schedule creation
disables this option. Even with Allow, each event wait needs approval.

- **Time** — “Resume on 3 May 2028 at 10 am UTC.” The proposal uses an absolute
  UTC timestamp such as `2028-05-03T10:00:00Z`.
- **Task** — “Resume when I check off Compare fares.” The PA needs read access
  and one open task with that exact title in the selected project's TASKS.md.
  Renaming, removing or duplicating the task can invalidate the wait.
- **Input** — “Find my reservation email and resume on the next email on that
  account mentioning Alderbrook.” Review the reference input number and optional
  literal phrase. This matches the connection and input type. Anyone sending to
  that account could match. The PA gets the new input number and must use the
  usual guarded tools to inspect it.

The app or daemon checks conditions while running and picks up saved waits
after restart. It can catch an input that arrived after the proposal while
you were deciding. A new message in the chat supersedes the wait. Archiving
the chat or losing access can also cancel it. A wake spends the remaining
turn budget and grants no permission for subsequent actions.
