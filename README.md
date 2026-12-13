# Proposer

A desktop assistant built around projects, files and approval decisions. [Documentation](docs/README.md) · [Current spec review](docs/SPEC-REVIEW.md) · [Original brief](SPEC.md) · [Pine review and architecture](ARCHITECTURE.md)

![Proposer desktop in the sample workspace](docs/overview.png)

## Open the desktop app

Open `dist/Proposer.app` on this Mac. It is a local ad-hoc signed build for Apple Silicon, without Apple notarisation. For development, run `npm ci` and `npm start` with Node 24.20 or later. Use `npm run mac` on macOS with Xcode command line tools to rebuild the bundle.

New installations open **Sample workspace**. Switch to **My workspace** at the bottom left before configuring your accounts. The workspace switch changes the active journal, connections and settings. **Live connections in either workspace perform real operations.** Only the active workspace is polled. New personal workspaces start with an Inbox project.

## Connect a tool

1. Under **Settings → Active tools**, expand Email, File / Folder Watcher or Calendar. Add a connection and give it a distinct display name and description. Add another instance for each mailbox, calendar or path.
2. In **General**, enter the endpoint and enable live input when ready. In **Inputs**, choose the polling interval and optionally pin the source to a project. Save, then use **Test connection** and **Check now**. The initial check records a baseline. It does not replay the entire source. Later additions and changes appear in **Inputs**.
3. In **Outputs**, choose Ask, Allow or Off. Save before using the form. Ask creates an exact request in Approvals. Allow performs the requested action immediately. Off blocks it. Pausing input polling does not disable outputs. After an uncertain delivery check the remote destination before retrying.
4. **Settings → Proposer → Outputs** controls review tasks, summaries, PA actions and recurring tasks. The offline reader runs for every enabled source. A source pin takes precedence. After relevance and intent checks the proposer compares the validated topic, specific intent and owner-authored source context with each project's ID and PROJECT.md. Ties and missing matches go to **Settings → General → Default project**, initially Inbox. Inputs records the reason. An attached proposer model can also evaluate the description.

### Email

Use an IMAP TLS host, port (normally 993), username, folder and app password. The IMAP connection is read-only. Optionally configure an SMTP server, port 465 for implicit TLS or 587 for STARTTLS, and sender address. SMTP shares the account credentials. Test connection checks incoming mail only. OAuth-only accounts are not supported. Changing an endpoint or account requires entering the credential again.

**Inputs → Read latest message once** checks one existing message without moving the normal cursor. A new task candidate from this check requires approval even under Allow. Rechecking a known UID does not duplicate it. Incoming mail is limited to 20 messages per check and the first 512 KiB per message. Only the parsed subject and text (up to 65,536 characters) and sender are retained. **Email → Sender pseudonyms** controls future disclosure. SMTP output supports one plain-text recipient per request.

### File / Folder Watcher

Choose an existing file or directory outside Proposer storage. Folder checks compare the immediate children by name, size, modification time and file identity, with a 5,000-entry limit. This is polling. Rapid intermediate changes can be missed. The owner can inspect item names, not file contents. A folder connection can create a new directory or a new .txt, .md or .csv file. Paths cannot traverse into subdirectories or replace existing files. An output within a watched folder can later appear as an input.

### Calendar

Enter the full CalDAV **calendar collection URL** with a trailing slash, plus username and app password for HTTP Basic authentication. This is the target calendar, not a discovery endpoint, account page or public ICS link. The server must support calendar-query REPORT and create-only PUT. Reads use entity tags, with an 8 MiB response limit. To create an event, enter its title and local start and end times. The approval shows UTC times. The client generates a unique event ID and sends If-None-Match to prevent replacement. No recurring event editor, auto-discovery or OAuth yet.

### Models

Open **Settings → Models** in the workspace you use for chat. You can run both connections together.

1. Choose **Add regular model** for PA chat. Enter the OpenAI-compatible chat completions base URL (often ending in `/v1`), model ID and any API key. Turn on **Enable model** and **PA chat**. Leave **Proposer review** off if Jev will handle it.
2. Choose **Add Jev model** for Proposer review. The defaults are `https://api.typesafe.ai/v1` and `jev-latest`. Enter your TypeSafe API key or configure a compatible System One server. Turn on **Enable model** and **Proposer review**.
3. **Save** each connection and use **Test connection**. Tests send synthetic data and can incur provider charges. Use HTTPS or HTTP on loopback. Redirects are rejected.

In **Chat**, check for the regular model's name and try “Hello”. Commands such as `tasks` always run locally. If you see **Local commands**, check both switches in step 1 on the existing model. By default only the current message is sent. **PA workspace and tools** adds conversation history and tool requests and requires [structured JSON replies](#pa-conversations).

Only one enabled model can hold each role. To use regular reasoning for review, pause Jev and turn on **Proposer review** on the regular model. Either provider receives the same limited candidate, project ID, change type, source type and owner-authored context. The offline reader keeps raw inputs local. Inspect the choice under **Inputs**. A `review` choice proceeds through policy, `skip` stops the task and an invalid response fails the proposal. There is no automatic retry with a different provider.

## Project workspaces

Open **Projects** and select a workspace. Select a folder before using **New file** or **New folder**. Select the project name at the top of the tree to return to its root. A file name without an extension gets `.md`. Text files up to 500 KB can be edited and versioned in the app. The editor supports Markdown, plain text, CSV, TSV, JSON, YAML, log and Org files. Task, note and summary documents appear as they are created.

Use **Open in Finder** to add supporting materials and refresh the app. Finder edits bypass app versioning. Keep secrets outside project folders. A workspace-enabled PA model can see supported text file names and request their contents. Linked files, dotfiles and binary attachments are excluded from the PA document list by path, type and size checks. File extensions alone cannot guarantee the contents are safe.

![Project file tree and editor](docs/workspace.png)

## PA conversations

In the main sidebar, **Chat → New chat** creates a persistent thread. The first message supplies a title. Rename, archive or restore threads in Chat. The project selector sets a preferred destination, while the PA can read across projects. Commands work locally without a model.

| Message | Result |
| --- | --- |
| `projects`, `tasks`, `tools`, `approvals` | List projects, open tasks, enabled tools or pending count |
| `read inbox PROJECT.md`, `read @memory PROFILE.md` | Read a managed text file, including a path such as `Plans/First draft.md` |
| `task Pack a charger`, `done Pack a charger` | Add a task or complete one unambiguous open task |
| `note Hotel has a lift`, `remember I prefer a quiet room` | Append a project note or personal memory proposal |

Use the tool menu above the bottom of the chat to submit connected outputs. Requests appear both inline and in Approvals, backed by the same operation. Approve the exact proposed content, reject it or refresh a stale task proposal. Allow can execute explicit commands and form submissions immediately, including sends. A model-generated PA draft always needs approval. Off removes the capability. Keep risky outputs on Ask.

With workspace access enabled, the model can receive the current prompt, up to 16 preceding turns from this thread, project IDs, available tools, connection names, text file names and requested project or memory text. It can request a document in 8,000-character chunks. It has no shell, raw inbox or configuration reader. The PA protocol uses JSON over chat completions. It supports up to five model calls per turn and three write steps per request. A successful operation can resume the model if the same thread remains current with no newer messages and its model settings are unchanged. Review the data you share with a hosted model. Text inside workspace documents can influence its decisions.

## Scheduled and Dreamer

**Scheduled → New job** and **Settings → Proposer → New job** create recurring tasks. Pick the target project, local time and weekdays. The PA command `schedule 09:00 Check outstanding invoices` proposes a daily schedule in the chat’s preferred project. The schedule and each task use separate output policies. If today’s time has passed, the first run can happen on the next check. Editing, pausing or removing a job blocks outstanding task requests for its old configuration.

The five local jobs use the timings of the existing Pine dreamer. They are independent presets, with no runtime dependency on Pine. No Pine memories, messages or credentials are imported. Jobs begin paused. Turn on each job, choose days and local wall time, then Save. Run now works independently of the timer. See the latest report from Scheduled or open Inputs for the complete history.

| Job | Initial local time | Behaviour |
| --- | --- | --- |
| Assimilation | Daily 00:00 | Propose explicit `Fact: ...` or `Preference: ...` messages for PROFILE.md with owner message IDs |
| Consolidation | Daily 00:20 | Merge identical Dreamer entries and retain source IDs |
| Reflection | Mon, Wed, Fri 00:40 | Apply an explicit `Correction: old => new` to an exact recorded declaration |
| Anticipation | Daily 01:00 | Report the first open task in each project |
| Prioritisation | Wed, Sat 01:20 | Flag a long profile or older declarations for manual review |

Enable **Settings → Dreamer → Review PA conversations** for assimilation and reflection. These jobs inspect owner messages across threads including archived ones, in batches of up to 500 per run. The checkpoint advances when messages are reviewed. Rejected changes are not automatically resubmitted. To revisit a declaration, send it again. Keep secrets out of chat. These are deterministic rules, not open-ended inference. The memory policy defaults to Ask. The separate project summary schedule preserves its existing UTC time.

## Events, storage and testing

**Settings → General** can keep the Mac app running after its window closes. Reopen through the Dock. Quit stops polling and schedules. A due job runs at most once per local day while the workspace is active, with no replay of prior days. Settings → Events lists input polling and links to Scheduled.

Toggle the sidebar RAM estimate in **Settings → General**. It sums process working sets and may count shared pages more than once. In **Settings → Storage**, event and inactive chat deletion both default to Never. For Pine’s periods select 30 and 7 days respectively. Cleanup runs on the next check after a change and then hourly. It removes settled event details, traces and quarantined content and clears whole inactive conversations including archived ones. Unresolved actions protect their thread. Saved file versions, task content, memory, event IDs and duplicate detection keys survive. Cleanup does not securely erase disk blocks.

The app and CLI share `~/.proposer`. Override this root with `PROPOSER_HOME` for isolated tests. First launch copies existing workspaces from the prior Mac app location or the original development checkout if present, leaving originals untouched. Subsequent edits to the old copies do not sync.

- `desktop.json` records the active workspace. Electron's local profile and logs are stored under the same root.
- `workspace/` and `sample/` keep separate Markdown files, journals and `config/` directories. Personal storage is created when first used.
- `config/policy.json` holds routing defaults, application preferences and internal permissions. `config/schedules.json` stores Dreamer overrides. `config/jobs.json` stores recurring tasks. `config/connections.json` holds connection settings and credential references. These are versioned on UI save. Use the UI for secret entry. Keys and passwords are encrypted with Electron safeStorage in `config/credentials.json` and are excluded from version history. Old encrypted entries can remain after connection changes.
- `journal.sqlite` stores plaintext quarantined data, traces, cursors, tasks proposed for approval, file history and the pseudonym key. Keep the entire directory private. See [the spec review](docs/SPEC-REVIEW.md) for limitations and the test matrix.

Run `npm test`, `npm run protocols` (requires OpenSSL and loopback access) and `npm run smoke`. Use `node scripts/smoke.js --packaged` for the Mac bundle. Run `npm run reader` after editing the WebAssembly source.

## Run the CLI experiment

Use Node 24.20 or later. Run npm ci first. Run from this directory.

```sh
npm test
node src/cli.js receive examples/flight.json
node src/cli.js pending
```

The trace should show four validated answers and a pending task. Inspect the full call, project, base hash and resulting file under `after`. Copy the 64-character token from that entry in place of TOKEN below. To decline, use `reject TOKEN` instead.

```sh
node src/cli.js approve TOKEN
node src/cli.js tasks
node src/cli.js trace 1
node src/cli.js history
node src/cli.js tick
node src/cli.js pending
```

On a fresh run the email is event 1. Use `inputs` to find other IDs. The first approval creates `~/.proposer/workspace/projects/inbox/TASKS.md`. The global list reads this file directly. The trace links to a project change and history contains both file images. The clock entry point `tick` proposes an open-task count for SUMMARY.md once per UTC day. It requires a separate approval by default. The CLI has no timer. Use the desktop for live outputs and model decisions.

- Use `raw ID` only for deliberate owner inspection. It prints quarantined content as JSON.
- Use `resume` to drain queued work and finish interrupted writes. Replaying the same message ID returns its original event. For another experiment change the fixture ID or use a fresh directory with `export PROPOSER_HOME="$(mktemp -d)"`.
- A conflict leaves the file untouched and closes the operation. Review the current file before submitting a fresh fixture. History snapshots can be copied back manually. The desktop editor also supports loading earlier versions.
- Only the owner should edit `~/.proposer/workspace/config/policy.json`. It starts as `{}`. Each of `projects.create_task`, `projects.add_task` and `projects.summarise` accepts `"ask"`, `"allow"` or `"off"`. Missing settings mean Ask. Off blocks execution even for an older request. Allow affects new proposals. Existing pending requests still need review.
- Keep the entire data directory private. It contains plaintext inputs, identifiers, the pseudonym key and file history. Tokens identify operations. Anyone with access to the CLI and directory can act as the owner.
