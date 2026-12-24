# Proposer documentation

Start with [installation and workspaces](../README.md#open-the-desktop-app).
The [coverage review](SPEC-REVIEW.md) shows which parts of the brief work today.

## Using Proposer

- [Android pairing and daemon](references/android.md) covers setup, the mobile workspace and chats.
- [Browser](references/browser.md) covers page watches, search providers and domain restrictions.
- [Connect a tool](../README.md#connect-a-tool) covers email, watched paths and calendars.
- [Regular and Jev models](../README.md#models) explains PA chat and Proposer review under [specification §9.4](../General.md#94-communication-protocol).
- [Review a proposed action](references/approvals.md) explains how to inspect a source, decide and handle an uncertain result.
- [Working with files](../README.md#working-with-files) covers the file tree, live Markdown editing and recovery.
- [PA conversations](../README.md#pa-conversations) covers threads, workspace access and commands.
- [Scheduled work and Dreamer](../README.md#scheduled-and-dreamer) describes jobs and when they run.
- [Storage and privacy](../README.md#events-storage-and-testing) lists the files kept on this Mac.

## Developing Proposer

- [Working rules and commands](../AGENTS.md) maps features to code and checks.
- [Bundled tool plugins](dev/plugins.md) covers registration, polling, outputs and restricted results.
- [Follow an input](dev/input-flow.md) traces a fixture from receipt to a versioned task.
- [Read-only SQL](dev/input-flow.md#read-only-sql) lists agent tables, access checks and query limits.
- [Security invariants](dev/invariants.md) describes what each boundary must enforce and where to check it.
- [Memory evaluation](dev/memory-eval.md) describes the reproducible ingestion/retrieval/reasoning baseline and the optional real-model run.
- [Assistant evaluation](dev/testing.md#assistant-evaluation) covers scripted scenarios and optional model comparisons.
- [Testing](dev/testing.md) covers isolated runs, failure cases and verification by subsystem.

## Design and scope

- [General.md](../General.md) defines the intended assistant and development principles. [SPEC.md](../SPEC.md) preserves the original brief.
- [Architecture and Pine review](../ARCHITECTURE.md) records design decisions, alternatives and earlier milestones.
- [Specification coverage](SPEC-REVIEW.md) separates implemented behaviour from remaining work.
