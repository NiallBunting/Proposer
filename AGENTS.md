# Working on Proposer

Proposer is a local, event-driven personal assistant. Projects and memory live in files.
The journal records work and decisions. Workers are replaceable. A fresh worker should
be able to resume from durable state without relying on a particular conversation.

## Before editing

Read the relevant sections of [General.md](General.md), especially §§2–3 and §26.
Use the [documentation index](docs/README.md) to find the current behaviour and
[coverage review](docs/SPEC-REVIEW.md) to identify gaps. Earlier milestones in
[ARCHITECTURE.md](ARCHITECTURE.md) explain decisions that may have since changed.

| Area | Start here | Code and tests |
| --- | --- | --- |
| Sources, quarantine, events, routing | [Input flow](docs/dev/input-flow.md), §§5–10 | `src/{connectors,live,bus,mail,reader,guard,routing}.js`, guard and live tests |
| Permissions, execution, recovery | [Invariants](docs/dev/invariants.md), §§11, 14–15, 18, 22 | `src/{policy,app,live,workspace,storage}.js`, app and live tests |
| PA, projects, memory, scheduled work | [PA conversations](README.md#pa-conversations), §§12–17 | `src/{assistant,dream,settings}.js`, desktop and live tests |
| Owner controls and UI | [Reviewing actions](docs/references/approvals.md), §§20–21 | `desktop/main.js`, `desktop/preload.cjs`, `src/desktop.js`, `desktop/*.jsx`, smoke script |

For a new subsystem, inspect the corresponding Pine source and the existing
[Pine findings](ARCHITECTURE.md#pine-findings). Record what to reuse, adapt or
replace and why. Pine informs source lifecycles, scheduling and workspace design.
Proposer separates raw input **before publication** and controls each output independently.

## Working rules

- Describe the smallest useful end-to-end change. Identify the event, allowed context,
  tool contract, policy decision, persistent result and how the owner can inspect it.
  For larger work, outline incremental steps. Keep §24 features deferred unless in scope.
- Flag contradictions, risks and significant open choices. Document assumptions and
  distinguish requirements from implementation decisions. Compare constrained Jev-style
  choices and ordinary reasoning against the same validator when changing model adapters.
- Follow the [security invariants](docs/dev/invariants.md). Sources emit events.
  Workers propose. Host code validates and executes. Never grant authority through a prompt,
  a workspace file, a model response or a quoted owner message.
- Give tasks a concrete next action when the input supports one. For example, an explicit
  flight confirmation request should propose “Confirm the flight booking if possible”.
  Approval to create that task grants no permission to contact the airline.
- Use plain ES modules with explicit extensions and React JSX in the renderer. Follow
  `.prettierrc`. Keep interfaces small, explain non-obvious constraints in comments and
  give actionable errors without exposing private data. Keep model instructions short
  and separate stable instructions from changing context.
- Edit the sources for generated assets. Rebuild `src/reader.wasm` from `src/reader.wat`.
  Leave `desktop/bundle.js` and `dist/` to the build scripts.

## Commands and verification

Use Node 24.20 or later and `npm ci` for a clean install. Use temporary storage and
synthetic data. **Live connections in either workspace can have real effects.**

| Command | When to run |
| --- | --- |
| `npm test` | Run the Node suite after code changes. |
| `npm run reader` | Rebuild after WAT changes, before testing. |
| `npm run protocols` | Check connector changes against loopback servers with OpenSSL. |
| `npm run smoke` | Build and exercise the Electron workflow after desktop changes. |
| `npm run memory-eval` | Run the deterministic memory baseline; add `-- --real` for a configured model evaluation. |
| `npm start` | Build and open the desktop app for manual checks. |
| `npm run mac` then `node scripts/smoke.js --packaged` | Build and verify the Mac bundle when changing packaging. |

Follow the [testing guide](docs/dev/testing.md). Add focused regression coverage for
changes to guards, permissions and other trust boundaries. Report what ran, what failed
and any relevant checks left unverified.

## Grow the documentation with the code

- Update the relevant guide in the same change as the behaviour it describes. For a new
  workflow or subsystem, add a focused page if none fits. Extend existing pages for small
  changes. Preserve useful reasoning and examples instead of keeping a per-task diary.
- Put owner instructions in `docs/references/` and contributor internals in `docs/dev/`.
  Link every new guide from [docs/README.md](docs/README.md) and its relevant entry point.
  Keep setup in the root README and this file short enough to scan.
- Update the coverage review when a requirement changes status. Record consequential
  decisions and trade-offs in the architecture notes. Keep each fact in one place and
  link to it. Verify links, examples and commands against the checkout.

## Adding Tools

If you want to add a tool ALWAYS check with the user.
