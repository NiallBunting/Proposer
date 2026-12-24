# Proposer on Android

The Mac runs the PA, polling and schedules. Android opens the paired workspace on Overview.
Keep the Mac awake, online and signed in. Both devices need network access. No port forwarding is required.

## Upgrade a paired phone

Update Proposer on the Mac and install Android 0.5.0 or later over your previous APK. Your pairing
stays saved. Earlier pairings keep task and chat access. For the other views, remove
any phones you no longer trust, then choose **Settings → Devices → Enable workspace
for all paired phones** on the Mac. Refresh on Android. This applies to every phone
paired to that workspace. [Enable approvals](#approve-from-android) separately for each trusted phone.

## Pair a phone from the desktop

1. Open the updated Mac app, select the workspace and go to **Settings → Devices → Add device**.
2. On Android install version 0.5.0 or later over the previous APK. Open Proposer.
   If already connected, tap **⋮ → Change Mac**. Choose **Scan QR code** or take
   a picture first and use **Choose QR photo**. The app reads the image locally.
3. Tap **Pair**. Compare the 12 characters on your phone with those on the Mac.
   Select **Allow device** only when they match. The QR invitation expires after
   90 seconds. If it expires, generate another. Avoid sharing or saving the code.
4. Keep Proposer running on the Mac for phone access. Enable background operation
   in General if you want to close the window. **Remove** in Devices revokes a
   saved phone. Adding or removing a device reconnects other phones briefly.
   Saved devices only have access while their workspace is active.

## Approve from Android

1. Update both apps. In **Settings → Devices** on the Mac, check the phone ID and choose
   **Enable approvals** beside that phone. Confirm only for a trusted device. Existing and
   new phones start with approvals disabled. Temporary terminal pairings cannot decide.
2. Open **Inbox** on Android and refresh. Tap **Review** to see the trigger, reason,
   destination and proposal. **View input** opens the processing history. PA requests
   also link to the conversation when available. For **Pipe · Untrusted input**,
   tap [**Inspect pipe**](approvals.md#pipe) to check the source and step awaiting approval.
3. Check the red removals and green additions for a file, or the exact request for a tool.
   Stronger shading marks changes within a line. Tap **Show more above** or **Show more below**
   to expand the surrounding text when available. The phone receives this context with the preview.
   For reader sharing, check the text, model and reuse notice. For sender sharing, choose
   the address and domain, domain alone for a role, or every address at that domain.
   Sender choices apply across mailboxes.
4. Tap **Approve** or **Reject** once. A decision applies immediately on the Mac.
   If the connection drops, refresh Inbox and check the destination before trying again.
   Changed workspace files close their pending requests. Old cards cannot approve a retry.

**Disable approvals** revokes decision and preview access for that phone. **Remove**
disconnects it entirely. Previously viewed data and completed actions cannot be recalled.
The [desktop review guide](approvals.md) explains disclosure and permission scope.

## Add context to an input

On a phone with [approval access](#approve-from-android), tap **View chat** in
a review or open **More → Inputs**, select a captured input, scheduled run or
Dreamer run and tap **View Proposer chat**, **View Schedule chat** or **View
Dreamer chat** near the top. If the link is missing after an update, restart
Proposer on the Mac and refresh the phone. The chat shows up to 60 events for
that input or individual run, including follow-ups from your Mac. Tap **View
input** to return to its processing history.

Type in **Add context…** and tap **↑**. A regular model must be enabled on
the Mac. If Proposer is busy, your message waits until the current turn ends.
Sending context leaves approval decisions separate. Tools set to Allow can
run immediately. The conversation can include sensitive replies and owner
messages. Opening the original capture requires separate permission.

## View original inputs

Update both apps. In **Settings → Devices** on the Mac, check the phone ID and
select **Enable originals** for that phone. Confirm only for a device you trust
with all retained and future inputs in this workspace. This permission starts
off, works independently of approvals and is unavailable for terminal pairings.

On Android, refresh and tap **More → Inputs**. Open an input and tap **View
original input**. You can read captured email headers and messages, watched
file paths, diffs and text when available, calendar changes and tool inputs.
Treat the text as untrusted. **Close** returns to the same place in the history.
A Reader-prepared watched edit includes the complete original in the preview.
You need both original input access and approval access to review it on the phone.
Opening the original neither shares it with an agent nor approves a request.

Choose **Disable originals** on the Mac to prevent further reads. This cannot
recall information already displayed. The phone requests the saved capture
only when you open it. Expired or oversized originals may be unavailable.

## Temporary terminal pairing

1. Install the debug APK from `android/build/outputs/apk/debug/Proposer-debug.apk`
   on an ARM64 device running Android 8 or later. Open Proposer and copy the phone ID.
2. Select the workspace to share in Proposer on your Mac. New installs start in Sample.
   Quit Proposer completely. From the checkout with Node 24.20+, npm dependencies and
   Rust installed, run the following, replacing PHONE_ID with the 64 characters shown
   on your own phone.

   ```sh
   npm run daemon -- PHONE_ID
   ```

3. Check the workspace printed in Terminal. Paste the **Mac ID** into the phone and tap
   **Connect**. Verify both public IDs through a trusted channel. Allow time for Iroh
   discovery on first use. The phone remembers the Mac after a successful request.

The Mac's Electron main process runs without a window. Run `npm start` in another
terminal in this checkout to show the desktop UI for approvals. Closing its window
keeps the daemon running. Quit the app or press Control-C in the daemon terminal to
disconnect. Restart with the same phone ID to reconnect or a different ID to replace
a lost device. Stop the daemon before changing workspace.

## Browse the workspace

**Overview** shows widgets and bar charts, approvals, open tasks, projects and
recent inputs. Tap a heading for the full list or an item for its details.

- In **More → Inputs**, choose **All sources** to filter Event history by source.
  The list shows local times and status badges. **Older inputs** loads the next
  100 matching events and **Latest inputs** returns to the newest page.
  Tap a row to [open its chat](#add-context-to-an-input) or inspect the decision
  and processing history. Follow each round of questions, unverified
  answers and format checks. Missing or rejected replies are flagged. Expand
  **More details** for tools and permission checks. Follow links to related
  events or review pending requests on phones with approval access. **Back**
  returns to the previous view.
- In **Inbox**, [review a request](#approve-from-android) or open its history.
  Open a notification and tap **Dismiss** once to mark it as read and remove it
  from Inbox on your Mac and paired phones. The run stays in Inputs until the event expires.
- [Overview widgets](../../README.md#scheduled-and-dreamer) stack on narrow screens.
  Wider screens can pair two one-column tiles. Rows set a minimum height so large text
  stays readable. Tap a view label to switch tabs. Views render locally without
  JavaScript and disappear at the deadline even if the connection drops.
- Tap a widget or notification to inspect the run that produced it. **Dismiss
  widget** asks for confirmation before removing the widget across devices.
  Its history remains available in Inputs until the event expires.
- In **To-do**, tap a task with an input number to see its source. Other tasks
  open a preview with a link to the project task file.

Under **More**, choose **Projects** or **Memory** to open a text document.
Documents open read-only.
Files must qualify for the desktop text editor and be at most 500,000 bytes.

**Chat** lists active conversations. Open one or start a new chat and try `projects`.
With workspace access, **Working…** opens as the Mac processes your message.
Tap the collapsed work summary above a reply to revisit short reasons, tool calls
and timing. Phones with [approval access](#approve-from-android) can also expand
tool inputs and temporary [Thinking details](../../README.md#pa-conversations).
Tap **Review** under a chat turn to inspect the same proposal as in Inbox.
You can approve or reject it there and stay in the conversation.
During a streamed reply the current thought opens and updates on refresh, then
folds as the next step begins. Tap a tool row to read a long reason in full.
While the PA works, tapping the send arrow adds a message to **After yield**.
Press and hold the send arrow to choose **Steer** or **After yield** for one message.
When the PA is idle, tapping sends normally.

With workspace access, both queues show messages waiting on the Mac, including
those added on desktop. Use the controls beside a waiting message.

- **↑** moves it into **Steering** for the current turn. The arrow dims when the
  current turn can no longer take corrections.
- **↓** moves it to the end of **After yield** as a separate follow-up.
- **×** cancels it before the Mac picks it up.

Moving or cancelling a message keeps your draft. If the connection drops, refresh
the thread to check where the message ended up before trying again.

A saved connection opens directly on Overview, even when the Mac is unavailable.
Use **↻** to retry or **⋮ → Change Mac** to pair again.

## Automatic refresh and notifications

Desktop pairings reconnect when Proposer opens. Terminal pairing lasts for the daemon session.
The current view refreshes on resume and every 30 seconds. An open chat
checks every five seconds and about every 350 ms during active work, subject to network latency.
Automatic refresh leaves the message box alone. It never resends a message.

Allow notifications when prompted after connecting. Use **⋮** and the Inbox, task and PA notifications option
to stop or resume background listening. If you denied the prompt, also enable notifications in Android settings. Android shows a quiet
ongoing notification while the service runs.

Update both apps, then expand the **Proposer** notification group to see new Inbox
items separately. Each request shows its action and event number, for example
**Create task · #42**. Alerts omit private text and paths.

- With [approval access](#approve-from-android), tap a request to review it, or expand
  its card and tap **Approve** or **Deny**. Check the full request in Proposer and
  tap **Confirm approval** or **Confirm denial**. To leave it pending, go back to Inbox.
  Sender requests offer **Choose scope** so you can select what to share.
- With workspace access alone, tap an alert to open Inbox. Unread messages and
  alerts without request details also open Inbox.
- Swiping away a card leaves the request pending. Resolved cards disappear on the
  next update. Tap a task alert to see open tasks or a PA alert to open that conversation.

Use the Android **Inbox and approvals** notification channel to mute only Inbox alerts.

The Mac checks every 10 seconds and sends changes over Iroh. The first connection
sets a silent baseline. Task and reply updates can combine into one alert per category,
with the most recent reply linked. An offline phone retries automatically. Battery
restrictions and lost connectivity can delay delivery. Reopen Proposer after a
reboot or force stop to resume listening.

## What the phone can access

New pairings and temporary daemon sessions share the workspace views above, including
personal memory and chat activity. Phones can read up to 60 events per active PA
thread and send PA messages.
Normal tool permissions apply, including **Allow** actions that may run immediately.
Phones with approval access can view specific held answers, entire reader snapshots
when requested, tool arguments and proposed file changes, and can authorise external actions.
Reading [original inputs](#view-original-inputs) requires separate permission. Configuration stays on the Mac. Responses over 4 MiB are rejected.

Iroh uses encrypted connections with public endpoint IDs, n0 discovery and relays.
Network services can observe connection metadata. The Mac key is encrypted by Electron
safeStorage in `phone-key.bin` under the Proposer home. Android keeps its key in
private app preferences with backup disabled. This is a debuggable development build.
Use a trusted phone and avoid granting USB debugging access to other computers.
Clearing app data or uninstalling generates a different ID on next launch.

## Build and check

On this Mac use JDK 17, Gradle 8.9, Android SDK 35, NDK 27.1.12297006 and
Rust with the aarch64-linux-android target or Homebrew Rust with standard library sources.
Set GRADLE to the Gradle executable if it is outside PATH. Run `npm run android`.
The daemon builds its Rust sidecar from the checkout. The Mac app bundles the same helper. Building the Mac app or running npm start requires Cargo.
Run `cargo test --manifest-path transport/Cargo.toml` for local Iroh authentication
and `node --test test/phone.test.js` for the workspace contract.
