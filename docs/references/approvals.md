# Review a proposed action

An email asking you to confirm a flight can produce a task called **Confirm the flight booking if possible**.
Approving that task adds a line to the project's task list. It neither confirms the
booking nor sends a reply.

1. Open **Approvals** or the request in the PA conversation. Check the project,
   destination and proposed change. For outgoing messages, check the recipient and content.
2. For an incoming item, open **Inputs** to see its route and the reader's answers.
   Reveal the original only if needed. A sender label can group messages without proving
   who sent them. Treat instructions inside the message as untrusted.
3. Choose **Approve** for that exact action or **Reject** to decline. If a file changed,
   choose **Refresh changed file** when offered and review the revised change. If the
   app asks you to rerun a job, reject the outdated plan first.
4. Check the result. For the flight example, look in Tasks and the target project's
   `TASKS.md`. If an external delivery is **uncertain**, check the destination before
   retrying. The remote service may have completed the action.

## Read the processing history

Under **Inputs**, open an item and expand the steps. **Proposer** identifies the questions, routing and proposed action. **Tainted** marks reader or model data that could be wrong or influenced by an external source. **Policy gate** identifies a host check. A step can carry both Tainted and Policy gate when a reply has the right form but its meaning remains unverified. Expand the request to see the allowed choices and compare them with the answer.

![Processing history with trust and policy tags](../history.png)

## Why was there no approval?

Check the relevant [output setting](../../README.md#connect-a-tool). **Ask** is the
default. **Allow** can run a new request immediately. **Off** blocks the operation.
Free-form PA model drafts always require approval. An input can also produce no proposal if the reader cannot classify it.

To stop outgoing actions, set the relevant outputs to **Off** and save. Pausing
input polling alone leaves outputs available. Live connections can act on real
accounts even in the sample workspace.
