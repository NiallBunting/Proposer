# Review a proposed action

An email asking you to confirm a flight can produce a task called **Confirm the flight booking if possible**.
Approving that task adds a line to the project's task list. It neither confirms the
booking nor sends a reply.

In **To-do** or **Overview**, long tasks wrap across lines. Select **Input #…**
before the project label to inspect the referenced input without changing completion.
The link appears when the task has an input reference and the input is still in history.

1. Open **Approvals** or the request in the PA conversation. Check the project,
   destination and proposed change. For outgoing messages, check the recipient and content.
2. For an incoming item, open **Inputs** to see its route and the reader's answers.
   The owner view shows mail directly and offers file diffs under **See more**. A sender label can group messages without proving
   who sent them. Treat instructions inside the message as untrusted.
3. Choose **Approve** for that exact action or **Reject** to decline. If a file changed,
   choose **Refresh changed file** when offered and review the revised change. If the
   app asks you to rerun a job, reject the outdated plan first.
4. Check the result. For the flight example, look in Tasks and the target project's
   `TASKS.md`. If an external delivery is **uncertain**, check the destination before
   retrying. The remote service may have completed the action.

## Sender disclosure

Proposer first sees every sender as `<username code>@<domain code>`; the codes are
stable per address and domain. Open **Approvals** for a new sender, choose what
Proposer may see across all mailboxes, then click **Allow**. For a message from
`alice@example.com` you can choose

- **This address only** to show Alice's full address without recognising the domain:
  other senders there remain username and domain codes and still prompt individually.
- **This username and whitelist domain** to show Alice's full address and to recognise
  the domain: other senders there show a stable username code followed by `@example.com`
  and still prompt individually.
- **All usernames from this domain** to show every address at the domain. This is stored
  as `*@example.com` and can also be added or removed under **Settings → Email → Allowed
  contacts**.

Domain access covers the exact domain, excluding subdomains. It clears other pending
requests for that domain. Use **Settings → Email → Allowed contacts** to search,
add or remove individual addresses and domains. Enter a domain as `example.com`.
Removing one entry leaves the other in place.

Role usernames such as `no-reply@`, `contact@` or `admin@` identify a function rather
than a person, so Proposer always sees them as `no-reply@<domain code>` and they never
ask for a decision. The real domain stays masked until you allow it: add `example.com`
under **Settings → Email → Allowed contacts** to show other usernames there as codes, or
`*@example.com` to admit every username. Role usernames are listed read-only under
**Settings → Email → Allowed contacts** and cannot be added or removed there.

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
focused answers. The prompt tells Proposer to avoid it for every question and
never use it as a fallback. Both tools require approval before sharing.
Pending answers still need your decision.

**Jev** controls structured choices, scores and probabilities when a Jev model is
connected. It leaves the separate task reviewer unchanged. **SafeTypes** controls
numeric and calendar questions. The initial one-word hint and input search remain
available independently. **Settings → Prompts** shows the tools available for an example email.

## Share a summary or excerpt

The [proposer](../../README.md#models) can ask any text question, including a request for
the sender, an exact excerpt or a generated explanation. **Share entire input**
releases everything in the displayed reader snapshot. For email this includes the
captured sender and up to 8,000 characters of message text. For watched files it
includes the path, change details, diff and captured file context when available. Pending disclosure
decisions also appear in **Approvals** with the other requests and are counted in its badge;
selecting one opens the input. **Decline all** declines held answers without sharing them.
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

Sharing does not approve a task, save a memory or make the quote trustworthy. A source
memory note has its own approval in **Approvals**. Check its full contents before saving.

## Read the processing history

In **Inputs**, a moon marks Dreamer runs, a clock marks scheduled tasks and a document marks file changes.
Open an item in **Inputs**. The source and capture time appear first. **Start details**
shows the event metadata. The timeline follows the one-word hint, proposer decisions,
reader answers, policy checks, approvals and execution in order. Question numbers stay
the same when an invalid answer gets a correction attempt.

For file changes, the Watcher row counts down with the Inputs list. Once processing
starts, the same row shows how long the input waited.

Expand **More details** to see question definitions, checked replies, tool calls or
validation errors. A proposer can give a short reason for its decision. Raw rejected
replies and private model reasoning stay out of the timeline. A valid answer can still
be incorrect. Earlier events can only show details that were originally recorded.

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
Expand a tool call to inspect the recorded arguments. In Proposer, PA and Dreamer chats,
expand **System prompt** or **Input message** to see the instructions or input introduction.
For email the introduction records the sender as shown to the model at that time, including
any masking, and the reader hint. The context lists available fields, projects and workspace
document names. It excludes raw source text and document contents. On watched files,
**Local file reference** shows the watcher’s SHA-256 hash of the relative path. This hash
stays local and is separate from the model request. Older events may lack input records.
Historical sender visibility is never inferred from today’s permissions.
Rule-based processing has no model prompt.

You can respond to pending requests inline. **Back to input** or Escape closes the
temporary view and returns to the timeline. Opening it creates no PA thread and runs
no tools. The underlying journal follows the event's retention settings.

With a regular model enabled, type a follow-up and press **Send command** or Enter.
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

Open **Settings → Workspace**. Choose **Deny** to hide and block a tool,
**Ask** to review each request in Approvals or Proposer chat, or **Allow** to
let it run automatically. These settings apply to incoming events and follow-up
commands. The model receives inspection results. Tools can overlap. For example,
denying read still lets grep and Bash see text if enabled. The
[standard model context](../../README.md#models) is independent of these settings.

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

- **ls** lists children. **find** matches part of a path. **grep** searches literal
  text. **read** opens a text file. **bash** runs a shell command. A review can
  make up to eight inspection calls.
- **edit** replaces one exact match. **write** creates or replaces a text document
  in an existing folder. Both default to Ask.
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
Free-form PA model drafts always require approval. An input can also produce no proposal if the reader cannot classify it.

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

## Proposal limit

Under **Settings → Proposer → General**, set **Maximum proposals per input**
from 1 to 10. The default is 2. Choose 1 for a single proposal at a time.
The limit is a ceiling. The assistant may propose fewer actions or none.
The limit counts proposed actions, not information-gathering calls: searches,
reader questions and allowed workspace reads may still be combined in one
response, with at most one approval-requiring call.

For example, an order change might warrant a draft reply and a calendar update.
A receipt might only merit a memory note. Review each proposal separately.
If two proposals change the same file, review the refreshed contents of the second
after approving the first. Reader questions, direct chat and scheduled jobs have
their own limits.

In the same settings, **Maximum model turns per review** (default 32, range 1–100)
bounds one review. Every model response counts as one turn, however many
independent calls it contains, and each tool has its own smaller limit. A review
continues after an action is recorded so the assistant can gather more evidence
or act again until the goal is met or the budget runs out. Recorded actions keep
their own approvals; a stopped review leaves them for you to review.
