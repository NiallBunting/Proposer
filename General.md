# Personal Assistant — Project Specification

**Version:** 0.2  
**Status:** Initial architecture and development brief

## 1. Project objective

Build a proactive, autonomous personal assistant inspired by:

- Pine: https://github.com/pmndre/pine
- OpenAI Dots
- Getting Things Done (GTD)
- Jev-style structured LLM decision-making

The system should receive events from multiple sources, understand their relevance, maintain personal knowledge, organise projects, perform research and propose or execute actions within user-defined permissions.

Unlike a conventional AI assistant, the system should not primarily exist as a collection of persistent agent conversations.

Instead, it should be built around:

- An event bus.
- Tool integrations.
- Secure input processing.
- Persistent project workspaces.
- Personal memory.
- Sandboxed agents.
- Deterministic permissions.
- Automatic file versioning.
- Continuous knowledge consolidation through dreaming.

The agents are processors that operate over persistent state. They are not themselves the persistent state.

## 2. Relationship to Pine

Use Pine as the reference architecture, particularly for:

- Event sources.
- Event bus.
- Scheduling.
- Workspaces.
- Goals.
- Agent configuration.
- Agent lifecycle.
- Direct chat.
- Integration architecture.

The intention is to follow Pine's approach broadly up to the point at which an event exists.

After that point, this project introduces a substantially different processing and security architecture.

Before implementation, inspect Pine's actual source code and determine which components can be reused, adapted or replaced. Do not assume a full rewrite or a direct fork is necessarily the best approach.

## 3. Core design principles

1. **Event-driven:** External and internal activity generates events.
2. **Project-centric:** Work is organised around objectives and project workspaces rather than conversations.
3. **File-first:** Projects, memory and configuration should primarily exist as human-readable files.
4. **Automatically versioned:** Every saved file change should create a recoverable version.
5. **Security by separation:** Agents exposed to untrusted information must be separated from unrestricted operational capabilities.
6. **Tool-based:** Capabilities should be provided through consistently defined tools.
7. **Default approval:** Tool outputs require approval unless the user explicitly configures otherwise.
8. **Proactive:** Projects should progress through scheduled reviews and relevant events without requiring continuous user instructions.
9. **Inspectable:** The user should be able to understand what happened, why and what changed.
10. **Model-independent:** The architecture should not depend on a particular LLM provider or reasoning framework.

## 4. High-level architecture

```text
External and internal event sources
                 |
                 v
          Tool input layer
                 |
                 v
             Event bus
                 |
                 v
             Input guards
       +---------------------+
       | Quarantined reader  |
       |         ^           |
       |         |           |
       | Validated protocol  |
       |         |           |
       |         v           |
       |      Proposer       |
       +---------------------+
                 |
                 v
          Proposed tool calls
                 |
                 v
       Deterministic policy engine
                 |
       +---------+---------+
       |         |         |
     Allow      Ask       Off
       |         |
       |     User approval
       |         |
       +---------+
                 |
                 v
            Tool execution
                 |
                 v
       Files, actions and events
```

The PA, project workers and dreaming agents also submit tool calls through the same policy engine.

Agents that become tainted by external information must communicate through input guards rather than being allowed unrestricted access to operational tools.

## 5. Tools

Tools should be first-class application components, rather than merely functions attached to an LLM.

Each tool should define:

- Name and description.
- Configuration.
- Credentials where applicable.
- Available inputs.
- Input metadata schemas.
- Available outputs.
- Output parameter schemas.
- Output permission settings.
- Execution behaviour.
- Event generation.
- Activity history.
- Backlog capabilities where applicable.

Tools may represent external integrations or internal system functionality.

### Example tools

| Tool | Capabilities |
|---|---|
| Email | Receive, reply, send, archive, mark as spam, import backlog |
| Projects | Create projects, create tasks, update files, complete tasks |
| Memory | Create, update and remove memories |
| Scheduling | Create, modify and cancel schedules |
| Notifications | Send phone notifications |
| Agents | Spawn workers, terminate workers, request access |
| Configuration | Modify system configuration |
| Calendar | Create, modify and cancel appointments |
| Browser | Conduct isolated research |
| Payments | Future purchasing and payment capabilities |

Internal operations such as creating tasks and modifying memory should use the same tool and permission architecture as external operations.

The user must also be able to operate these capabilities directly through the application UI.

## 6. Event bus

The event bus should broadly follow Pine's architecture.

Possible event sources include:

- Incoming emails.
- Direct user chat.
- Scheduled events.
- Calendar changes.
- Webhooks.
- File changes.
- Project updates.
- Completed tasks.
- Agent completion.
- Tool execution.
- Monitoring changes.
- User approvals.

Events should be persistent, identifiable and traceable.

The event system should support deduplication, retries and protection against recursive event-processing loops.

A tool executing an operation may produce a new event.

For example:

```text
Email received
    -> Project quotation updated
    -> Project file changed
    -> Project worker spawned
    -> Research completed
    -> Approval requested
```

Events should carry provenance and trust information.

The existence of an event does not establish the truth of claims contained within it.

## 7. Tool inputs

The tool defines which metadata becomes available to the proposer.

The metadata should be generated deterministically wherever possible, rather than extracted or invented by the quarantined model.

### Email input example

```yaml
event_id: evt_00192
event_type: email.received
sender: a82cf@d19e2
received_at: 2026-12-13T19:30:00Z
source: live
hint: flight
```

The Email tool generates all metadata except the single-word hint.

The raw email remains in quarantined storage and is not automatically available to operational agents or the proposer.

The user should be able to inspect exactly which metadata the tool exposes.

Different tools may have different input metadata schemas.

## 8. Email identity and contact disclosure

Email addresses should initially be represented using independently identifiable pseudonymous components.

Conceptually:

```text
HMAC(local-part)@HMAC(domain)
```

The local-part identifier should preferably be domain-scoped to avoid unnecessarily linking identical usernames across unrelated organisations.

The identifiers should be stable.

The proposer should be able to recognise:

- Repeated emails from the same sender.
- Multiple senders sharing the same domain.
- Relationships between previously anonymous and subsequently recognised senders.

The user should be able to approve disclosure of either:

- The organisation/domain.
- The complete individual contact.

For example:

```text
Initially:

a82cf@d19e2
b31fa@d19e2

After domain approval:

a82cf@example.com
b31fa@example.com

After individual contact approval:

alice@example.com
b31fa@example.com
```

The original identifiers and their mappings should remain available for historical correlation.

The system may notify the user when it encounters an unknown sender or organisation that would benefit from recognition.

Contact recognition must not automatically imply authentication, authority or trust.

## 9. Input guards

The input guards are responsible for processing untrusted external information without directly exposing unrestricted operational agents to it.

They consist of:

1. A quarantined reader or tainted agent.
2. A proposer.
3. A validated communication protocol.
4. Deterministic validators.
5. An approval mechanism for unrestricted information.

### 9.1 Quarantined reader

The quarantined reader receives the raw external content.

For email processing, a temporary reader is instantiated for the individual event.

The reader should have read-only access to the relevant system context, including personal memory and project information. The intention is that it should already possess the contextual information available to the proposer rather than learn new information through interrogation.

The reader must not have:

- Unrestricted operational tools.
- Write access to trusted workspaces.
- Independent communication capabilities.
- Unrestricted outbound network access.
- Authority to execute actions.
- Persistent private memory across events.

The reader is disposed of after processing.

It must be assumed that the reader can be compromised by instructions contained within the external input.

### 9.2 Initial single-word hint

Initially, the reader is only permitted to communicate one English word describing the input.

For example:

```text
flight
invoice
meeting
insurance
appointment
```

The word must exactly match an approved vocabulary.

Validation must be deterministic and independent of the model.

Invalid responses must be rejected.

The initial hint is advisory and may be completely incorrect.

No additional model-generated metadata may accompany the hint.

### 9.3 Proposer

The proposer exists within the input security layer, not within individual projects.

It has read-only access to:

- All projects.
- Personal memory.
- Relevant historical information.
- Recognised contacts.
- Available tool definitions.
- Relevant system context.

It does not initially receive the raw external content.

The proposer uses its existing knowledge and the initial metadata to:

- Form possible interpretations.
- Identify potentially relevant projects.
- Ask questions about the input.
- Extract bounded factual information.
- Generate possible tool calls.
- Ask the reader whether candidate actions correspond to the input.
- Decide whether further interrogation is required.
- Request approval to access unrestricted information.

The proposer can invoke tools through the policy engine, subject to the same permissions as other agents.

It cannot bypass the policy engine.

### 9.4 Communication protocol

The proposer should be able to choose between different methods of interrogation.

Jev-style structured decisions may be useful for some questions, but not every question needs to use Jev or a decision-specific model.

Ordinary reasoning LLMs should also be supported.

The important restriction is the externally enforced response format, not the underlying model's reasoning process.

Supported response types should include:

| Type | Permitted response |
|---|---|
| Initial hint | One approved English word |
| Boolean | True or False |
| Choice | One of the specified options |
| Multiple choice | Bounded selection of specified options |
| Integer | Integer within permitted bounds |
| Decimal | Number within permitted bounds |
| Date | Validated date |
| Datetime | Validated timestamp |
| Enumeration | Exact match against supplied values |

Questions should also support:

- `Unknown`
- `Other`

`Unknown` means the reader cannot determine the answer.

`Other` means the permitted responses do not adequately represent the answer, or the reader wants to propose something outside the permitted response format.

These should be explicit protocol outcomes rather than unrestricted strings.

The proposer can issue multiple questions, potentially in batches.

For example:

```text
Q: Does this relate to the Summer Holiday project?
Type: Boolean

A: True
```

```text
Q: What type of communication is this?

Options:
- Booking confirmation
- Booking cancellation
- Booking amendment
- Marketing
- Unknown
- Other

A: Booking confirmation
```

```text
Q: What is the departure date and time?
Type: Datetime

A: 2027-06-14T08:30:00+01:00
```

```text
Q: What is the total price in GBP?
Type: Decimal

A: 245.00
```

Every response must be validated by conventional code.

Free text must never cross the guard automatically.

Text is permitted only when the proposer has already supplied it as one of a finite set of options, or when a human has explicitly approved its disclosure.

### 9.5 Handling Other

When the reader returns `Other`, the proposer can:

- Generate additional options.
- Ask different questions.
- Request that the reader generate an unrestricted proposal.
- Request approval to inspect the full source content.
- Abstain from further processing.

There should be a maximum interrogation budget to prevent excessive questioning, cost and information leakage.

Unrestricted proposals must remain quarantined until reviewed and approved by the user.

Approving access to external text does not automatically establish its truth or make it safe to treat as instructions.

### 9.6 Candidate tool calls

The proposer may formulate one or more candidate tool calls based on its existing knowledge and extracted information.

For example:

```text
Option A:
projects.create_task(
    project="summer-holiday",
    task="Confirm the flight booking if possible"
)

Option B:
projects.record_booking(
    project="summer-holiday",
    departure="2027-06-14T08:30:00+01:00",
    price=245.00
)

Option C:
notifications.notify_user(
    message="A flight booking requires your attention"
)

Option D:
Unknown

Option E:
Other
```

The quarantined reader may select an option or answer questions about whether it corresponds to the incoming information.

It must not be allowed to modify the supplied option or insert arbitrary parameters.

Once selected, the tool call is submitted to the deterministic policy engine.

The reader's selection is not itself authorisation.

Multiple independently authorised tool calls may result from one input.

### 9.7 Creating new memories and notes

Some information cannot be represented through bounded values.

For example, the proposer may ask:

```text
Does this email contain information that should be
recorded in personal memory?
```

If the reader answers yes, an isolated model may generate a candidate memory entry.

The candidate remains quarantined and is presented to the user for inspection, editing and approval.

Once approved, it may be submitted to the Memory tool under its normal policy.

The same process may be used for project notes, document extraction and other unrestricted content.

## 10. Input inspection

The application should contain an Inputs section.

This provides a transparent history of events and their processing.

For each input, the user should be able to inspect:

- Original source content.
- Tool-generated metadata.
- Initial single-word hint.
- Proposer questions.
- Available response options.
- Reader answers.
- Validation results.
- Rejected responses.
- Candidate tool calls.
- Selected tool calls.
- Policy decisions.
- Approval requests.
- Executed actions.
- Associated projects.
- Resulting file changes.
- Errors and unresolved information.

Raw external content can be displayed to the human without automatically becoming available to privileged agents.

The intention is to make the system inspectable without requiring the user to read entire agent conversations.

## 11. Policy engine

Every tool output should have a deterministic permission setting.

Three initial states are required:

| State | Behaviour |
|---|---|
| Allow | Automatically execute when all applicable checks pass |
| Ask | Require user approval |
| Off | Operation is unavailable and cannot be requested |

All tool outputs default to `Ask`.

An operation marked `Off` should:

- Be omitted from available agent capabilities.
- Be rejected if invoked directly.
- Not generate an approval request.
- Not be indirectly enabled by an agent attempting to circumvent the restriction.

The initial policy system should remain simple and primarily operate per tool output.

For example:

```yaml
email:
  send: ask
  reply: ask
  archive: allow
  delete: off
  mark_as_spam: ask

projects:
  create_project: ask
  create_task: allow
  update_file: ask
  delete_project: off

notifications:
  notify_user: ask

memory:
  update_memory: ask
```

The policy engine must be independent of LLM judgement.

All agents, including the proposer, PA, project workers and dreaming workers, are subject to the same tool policies.

Approval must apply to the exact operation and parameters presented to the user.

Agents must not be able to modify an approved operation afterwards.

Agent sandbox restrictions and information-flow restrictions remain applicable even when a tool output is set to Allow.

## 12. Projects

Projects are the primary organisational unit.

A project is inspired by the GTD definition of a desired outcome requiring work.

A project should have:

- A persistent workspace.
- Goals.
- Context.
- Tasks.
- Supporting documents.
- Research.
- Decisions.
- Records.
- Relevant event history.
- Agent configuration where necessary.
- Completion criteria.

An example workspace:

```text
projects/
  summer-holiday/
    PROJECT.md
    AGENT.md
    PLAN.md
    CONTEXT.md
    TASKS.md
    DECISIONS.md
    notes/
    research/
    documents/
    bookings/
    records/
```

The exact file conventions are not yet fixed.

Projects should be directly editable by the user.

Agents should be able to work on projects within their permissions.

Projects must exist independently of particular agent instances or chat histories.

Standalone tasks should also be supported.

Longer-term ongoing responsibilities may be represented as areas or persistent workspaces, although this does not need to be implemented initially.

## 13. Proactive project workers

Projects should be capable of progressing independently.

Workers may be spawned when:

- A scheduled review occurs.
- A relevant input is processed.
- A project file changes.
- A task is created.
- New information becomes available.
- A dependency is resolved.
- The user explicitly requests work.

For example:

```text
A flight price is received by email.
The proposer extracts the price.
The Projects tool updates the relevant project.
The project update generates an event.
A worker is spawned.
The worker evaluates the new price against existing options.
Further research or an approval is proposed.
```

Workers should broadly follow Pine's workspace and goal concepts.

A worker should be instantiated with an objective and an isolated workspace.

It should perform bounded work, produce persistent outputs and terminate when appropriate.

The project persists after the worker terminates.

Agents should not need to remain permanently running.

## 14. Agent sandboxing

Agents should be sandboxed and unable to access files or resources outside their authorised workspace.

### Project workers

Project workers should normally have access only to:

- Their assigned project.
- Explicitly supplied context.
- Permitted tools.
- Authorised working resources.

They should not automatically access unrelated projects.

### Personal assistant agent

The main PA agent may have a broader coordination role.

It should have its own workspace and be able to request access to additional projects, files and capabilities.

It should also be capable of proposing configuration changes.

These requests remain subject to the applicable permission policies.

The PA cannot independently grant itself new privileges.

### Research workers

Research workers that access the internet should be classified as tainted from initialisation.

For example, a project may require research into flights.

A research worker can be spawned with:

- A research objective.
- Its own isolated browser.
- A limited research environment.
- The minimum contextual information necessary.

The research worker's findings should be communicated through a proposer and the same validated guard protocol used for incoming emails.

It must not directly write unrestricted research findings into trusted project files.

A browser worker should not initially possess payment credentials, unrelated authenticated browser sessions or unrestricted personal memory.

## 15. Taint and information flow

Taint should be a first-class property of agent execution.

An agent exposed to untrusted external content must not retain unrestricted clean-agent capabilities.

Example classifications:

| Agent | Classification |
|---|---|
| PA | Clean, unless exposed to untrusted content |
| Project worker | Clean, unless exposed to untrusted content |
| Email reader | Tainted |
| Browser research worker | Tainted |
| Proposer | Guarded |
| Dreaming worker | Depends on input provenance |

The input guard mechanism should be reusable across different external information sources, rather than being specific to email.

A tainted agent may communicate through restricted response channels or propose unrestricted information for human review.

Taint and provenance must also be considered when storing derived information. Saving external information into a file must not automatically make it trusted.

## 16. Personal memory

Personal memory exists separately from individual projects.

It contains persistent knowledge about the user.

For example:

```text
memory/
  PROFILE.md
  PREFERENCES.md
  PEOPLE.md
  ROUTINES.md
  GOALS.md
  CONTEXT.md
```

Memory may include:

- Personal circumstances.
- Preferences.
- Relationships.
- Routines.
- Long-term goals.
- Historical decisions.
- Relevant observations.
- Inferred behavioural patterns.

The user must be able to directly inspect and edit personal memory.

The system should distinguish:

- Explicit user declarations.
- Verified facts.
- External observations.
- Model inferences.
- Unresolved assumptions.

Personal memory should not be treated as a collection of unrestricted conversation transcripts.

## 17. Dreaming

Dreaming is a scheduled knowledge-maintenance process.

It operates on both personal memory and project workspaces.

Its responsibilities include:

- Consolidating related information.
- Removing duplication.
- Identifying contradictions.
- Identifying outdated information.
- Organising files.
- Generalising recurring preferences.
- Maintaining useful summaries.
- Archiving obsolete knowledge.
- Identifying unresolved issues.
- Promoting relevant project knowledge into personal memory.

Dreaming workers should be capable of updating memory and project files through the relevant tools.

They are subject to the same policy engine as other agents.

Dreaming must preserve provenance and uncertainty.

Repeated unverified information must not become verified simply because it has been consolidated.

Dreaming must not independently infer or grant new security permissions.

## 18. File storage and automatic versioning

Files should be the primary representation of project state, knowledge and configuration.

The user should not need to perform Git operations manually.

Every saved file change should automatically create a version.

The underlying implementation may use Git or another equivalent versioning mechanism.

Version history should be maintained independently for:

- Individual projects.
- Personal memory.
- Configuration.
- The PA workspace.

Individual file history must also be inspectable.

The system should support:

- Change attribution.
- Timestamps.
- Diffs.
- Rollback.
- Restoration.
- Concurrent worker changes.
- Conflict detection.

Related multi-file operations should ideally be recorded as a coherent versioned change.

Agents should not be able to bypass protected file-write policies by directly modifying authoritative workspace files. A staging or controlled-write mechanism may be necessary.

A database may support operational requirements such as event queues, scheduling, indexing and execution state.

However, files should remain the authoritative representation of user-editable workspace content.

## 19. Backlog processing

Tools that connect to existing information sources should support importing historical data.

For example, when the user first connects an email account, the system should be capable of reading historical emails.

This is an important addition to the Pine-inspired architecture.

Backlog processing will likely be a largely one-off initialisation process.

Its purpose is to discover:

- Existing contacts.
- Organisations.
- Personal preferences.
- Historical decisions.
- Potential projects.
- Existing commitments.
- Relevant knowledge.
- Unresolved obligations.

Processing thousands of historical emails through the full individual interrogation protocol may be unnecessarily expensive.

A separate batch synthesis process should therefore be considered.

Historical synthesis may produce candidate memory files and project records in batches.

Unrestricted synthesis should remain quarantined until reviewed and authorised.

Historical processing should not automatically trigger external actions such as sending replies to old emails.

The exact balance between restrictions, usefulness and processing cost remains open.

## 20. System outputs

The system should eventually support the following output categories.

| Output | Examples |
|---|---|
| Tasks | To-dos, delegated work, follow-ups, shopping lists |
| Notes | Meeting minutes, ideas, observations, personal preferences |
| Calendar events | Meetings, appointments, deadlines, time blocks |
| Reminders | Birthdays, renewals, medication, things to chase |
| Bookings | Restaurants, flights, hotels, appointments, tickets |
| Communications | Emails, messages, invitations, responses |
| Documents | Reports, letters, presentations, forms, itineraries |
| Research | Comparisons, recommendations, shortlists, answers |
| Transactions | Purchases, payments, refunds, subscriptions |
| Records | Receipts, contact details, reference numbers, expenses |
| Decisions | Prioritisation, selections, approvals within delegated authority |
| Completed actions | Cancellations, arrangements, submissions, resolved problems |
| Monitoring | Status updates, alerts, outstanding dependencies, exceptions |

Outputs should normally belong to their relevant project or workspace.

Relevant outputs should also surface in global lists.

For example, a project task should appear in the main to-do list.

These should be different views of the same underlying information, not independently maintained duplicates.

## 21. User interface

The application should be workspace-first rather than chat-first.

The main interface should contain the following sections.

### Approvals

Pending decisions, proposed tool calls and unrestricted information awaiting review.

The user should be able to inspect, approve, reject or edit proposed changes where appropriate.

### Lists

Aggregated information across projects, including:

- Tasks.
- Calendar.
- Reminders.
- Waiting-for items.
- Notes.
- Bookings.
- Other relevant outputs.

### Projects

Persistent project workspaces with directly editable files.

The user should be able to inspect file histories and agent changes.

### Personal memory

A directly editable workspace containing knowledge about the user.

### Chat

A direct communication channel with the PA.

Chat should support requests, questions and potentially important alerts.

It should not become the primary repository of project knowledge.

### Inputs

An inspectable history of incoming events and their complete processing traces.

### Tools and settings

A configuration interface for:

- Connected integrations.
- Tool input schemas.
- Tool outputs.
- Permission states.
- Contacts.
- Backlog processing.
- Agent settings.
- Schedules.
- System configuration.

The exact placement of notifications and alerts remains open.

The normal user experience should primarily involve editing files, reviewing tasks, inspecting projects and approving actions.

## 22. Security objectives and limitations

The architecture does not attempt to guarantee that prompt injection can never occur.

Instead, it aims to constrain what compromised models can communicate and cause the system to do.

The system must assume:

- A quarantined reader can lie.
- A valid response can contain false information.
- A selected option can be maliciously influenced.
- An apparently recognised contact can be compromised.
- External research can contain prompt injection.
- Persistent memory can be poisoned.
- Individually permitted actions can collectively cause harm.

The deterministic policy engine limits operational authority but cannot necessarily determine whether the reasoning behind an action is correct.

Important security requirements include:

- Deterministic response validation.
- Restricted communication channels.
- Bounded interrogation.
- Sandboxed execution.
- Controlled filesystem writes.
- Network isolation where required.
- Explicit approval of unrestricted information.
- Separation of credentials from agent contexts.
- Persistent provenance.
- Protection against recursive event loops.
- Independent policy enforcement.
- Auditability.

The quarantine mechanism should be treated as a proposed security architecture requiring adversarial testing, not as a formally proven solution.

## 23. Minimum viable product

Start small.

The first implementation should establish the architectural foundations without attempting to build a complete autonomous assistant.

### Initial infrastructure

- Pine-inspired event bus.
- Persistent event history.
- Direct chat.
- Scheduled events.
- Tool registry.
- Deterministic policy engine.

### Initial tools

- Email.
- Projects.
- Memory.
- Scheduling.
- Notifications.
- Agent lifecycle.

### Initial input guards

- Temporary quarantined email reader.
- Single-word hint.
- Deterministically generated email metadata.
- Sender and domain pseudonyms.
- Proposer with read-only contextual access.
- Boolean, enumeration, choice, numeric and datetime questions.
- Unknown and Other responses.
- Candidate tool call selection.
- Approval for unrestricted information.
- Complete processing trace.

### Initial workspaces

- Projects.
- Personal memory.
- PA workspace.
- Configuration.
- Automatic version history.
- Basic global task aggregation.

### Initial user interface

- Approvals.
- Projects and file editor.
- Personal memory.
- To-do list.
- Chat.
- Inputs.
- Tool configuration.

### Initial autonomous functionality

- Route relevant information into projects.
- Propose project file changes.
- Create tasks.
- Propose email actions.
- Spawn bounded project workers.
- Run scheduled memory and project consolidation.

### MVP success scenario

The system should demonstrate the following complete lifecycle:

1. An email is received.
2. The Email tool generates metadata.
3. The quarantined reader generates a single-word hint.
4. The proposer asks constrained questions.
5. The reader returns validated answers.
6. The proposer generates candidate tool calls.
7. The reader selects an appropriate candidate.
8. The policy engine requests approval.
9. The user approves the operation.
10. A project file or task is updated.
11. The change is automatically versioned.
12. The change appears in the global interface.
13. A relevant project event may trigger additional work.
14. The complete processing history is inspectable.
15. A subsequent dreaming process consolidates relevant knowledge.

## 24. Features to defer

Do not initially attempt to implement:

- Autonomous financial transactions.
- Credit card integrations.
- Unrestricted computer-use agents.
- Complex browser automation.
- Extensive third-party integrations.
- Sophisticated multi-agent coordination.
- Complex policy inheritance.
- Multi-user collaboration.
- Advanced monitoring.
- Fully autonomous purchasing or bookings.

The architecture should accommodate these capabilities later without requiring a fundamental redesign.

## 25. Outstanding design questions

The following remain deliberately unresolved:

- Whether to fork Pine or reuse selected components.
- Whether Jev itself should be supported or only a compatible decision interface.
- Exact model providers.
- Exact interrogation budgets.
- Exact vocabulary for initial hints.
- Storage and versioning implementation.
- Agent containerisation technology.
- Exact PA workspace structure.
- How project goals and worker triggers are represented.
- How concurrent file changes are reconciled.
- How provenance is represented within human-readable files.
- How unrestricted information is reviewed and admitted.
- How large historical backlogs are synthesised efficiently.
- How sensitive information is permanently deleted from version history.
- How notifications and alerts appear in the UI.
- How information-flow restrictions are enforced for browser workers.

These questions should not prevent development of a small initial architectural prototype.

## 26. Instructions for the development agent

Begin by reviewing this specification and inspecting the Pine repository.

Then:

1. Identify which existing Pine components can be reused.
2. Identify where this architecture diverges from Pine.
3. Examine the feasibility of a Jev-style decision interface alongside ordinary LLM reasoning.
4. Identify major architectural flaws, security vulnerabilities and contradictions in this specification.
5. Propose a minimal technical architecture and repository structure.
6. Define the core interfaces for events, tools, policies, agents, workspaces and input guards.
7. Propose an incremental implementation plan.
8. Identify the smallest useful end-to-end vertical slice.
9. Establish automated tests, particularly for the input guard and policy engine.
10. Avoid prematurely implementing advanced features.

Do not silently resolve significant architectural ambiguities. Document assumptions and distinguish requirements from implementation decisions.

Prefer simple, modular implementations with well-defined interfaces.

The central design philosophy is:

**Events drive activity.**

**Tools define capabilities.**

**Input guards constrain untrusted information.**

**Policies govern authority.**

**Projects organise work.**

**Files preserve state.**

**Memory maintains personal context.**

**Dreaming consolidates knowledge.**

**Agents are replaceable workers, not the system itself.**
