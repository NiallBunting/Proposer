# Memory evaluation

A repeatable baseline for measuring Proposer's memory system, inspired by
Mem0's memory benchmark categories. It replays a synthetic story through the
real application — `Desktop` and `Live` in an isolated temporary workspace —
and never contacts live services. No Mem0 code, semantic search, embeddings
or storage dependencies are involved, and the harness changes no prompts,
permissions, tool capabilities or memory architecture.

## The story

Six fictional email events are ingested and owner-approved into memory notes.
An owner-seeded `MEMORY.md` and a `travel` project document provide knowledge
outside the notes. Eight follow-up questions — each riding a separate
conversation — probe the memory surfaces. All data is fictional and generated
fresh per run in a temporary directory that is removed afterwards.

## Stages and dimensions

Each result is scored in three stages:

1. **Ingestion** — was the relevant information retained? The note file must
   exist, contain the expected fragments and carry the host-written
   `source:` provenance.
2. **Retrieval** — was the appropriate memory made available to the agent?
   The harness inspects the captured privileged request context: every target
   fact must appear in the standing context (`markdown`) or in workspace tool
   results (`workspace`).
3. **Reasoning** — did the agent interpret and use the retrieved information?
   The final reply is scored against a per-probe rubric.

| Probe         | Dimension                                   | Surfaces probed                                      |
| ------------- | ------------------------------------------- | ---------------------------------------------------- |
| `recall`      | Recall across separate conversations        | memory note                                          |
| `paraphrase`  | Retrieval with differently worded questions | memory note                                          |
| `supporting`  | Supporting knowledge outside MEMORY.md      | project document                                     |
| `integration` | Integration of multiple memories            | MEMORY.md + memory note                              |
| `correction`  | Correction of outdated knowledge            | corrected note; stale wording fails the rubric       |
| `conflict`    | Handling conflicting observations           | both notes; the answer must acknowledge the conflict |
| `uncertainty` | Preserving uncertainty and provenance       | uncertain note; hedging required, certainty fails    |
| `missing`     | Acknowledging missing information           | no target; the answer must admit the gap             |

## Metrics

Where practical the report gives: retrieval accuracy (targeted probes whose
facts reached the context), answer correctness (rubric pass rate), tool calls
(proposer turns, reader calls, Jev calls, workspace inspections), context
tokens (an estimate from serialised request length divided by four — there is
no tokenizer dependency) and execution duration (ingestion, probes, total).

## Running the evaluations

Deterministic baseline — no model, no network, safe in CI:

```sh
npm run memory-eval            # prints the report; exits non-zero on a regression
npm run memory-eval -- --out results.json
npm run memory-eval -- --filter correction   # narrow probes by id or dimension
```

The same run is asserted by `test/memory-eval.test.js` under `npm test`.

Real-model evaluation — opt-in, against any OpenAI-compatible endpoint:

```sh
MEMORY_EVAL_BASE_URL=https://your-endpoint/v1 \
MEMORY_EVAL_API_KEY=... \
MEMORY_EVAL_MODEL=model-id \
npm run memory-eval -- --real --out results-model-x.json
```

Repeat with different `MEMORY_EVAL_*` values to compare models; keep the JSON
reports to track the baseline over time. Real mode runs the identical story
and rubrics. It may take several minutes.

## Interpreting results

In stub mode the "agent" is a scripted responder that answers strictly from
what reached its context. It is a wiring probe: it proves that ingestion,
retrieval and the answer path work, and that a regression in any stage shows
up as a failure. It does not measure reasoning quality.

In real mode the model answers for itself and the same rubrics score the
reply. Scoring is lexical (case-insensitive substring checks), so paraphrases
of a correct answer can fail; read the `replyExcerpt` fields in the JSON
output before judging a model. Real-mode results are model-dependent and
never gate the test suite.

The harness acts as owner inside the evaluation workspace: memory notes it is
offered are approved, any other pending operation is rejected, and disclosure
requests are always declined — held reader text is never released to the model
by the harness, keeping the quarantine-release invariant intact.

## Recorded baseline (stub mode)

Run on 2026-12-16 with the repository's test suite green:

```text
Proposer memory evaluation — stub mode

Ingestion (retained with provenance)
   ok evt-anniversary      1 note(s)
   ok evt-offsite          1 note(s)
   ok evt-correction       1 note(s)
   ok evt-dinner           1 note(s)
   ok evt-invoice-ok       1 note(s)
   ok evt-invoice-bad      1 note(s)

Retrieval and reasoning
   ok  ok  recall         recall-across-conversations        reserved at Chez Verte:workspace VERTE-4417:workspace
   ok  ok  paraphrase     paraphrased-retrieval              reserved at Chez Verte:workspace March 14:workspace
   ok  ok  supporting     supporting-knowledge               seats 8:markdown
   ok  ok  integration    multi-memory-integration           Ana:markdown Maria:workspace
   ok  ok  correction     correction-of-outdated-knowledge   Porto:workspace
   ok  ok  conflict       conflicting-observations           approved:workspace rejected:workspace
   ok  ok  uncertainty    uncertainty-and-provenance         Maria:workspace unclear:workspace
   ok  ok  missing        missing-information

Summary
  ingest accuracy        6/6
  retrieval accuracy     7/7
  answer correctness     8/8
  tool calls             47 (proposer 26, reader 14, jev 0, inspections 7)
  context tokens (est.)  104817 (serialised chars / 4 heuristic)
  duration               153 ms (ingest 88 ms, probes 58 ms)
```

Durations and token estimates vary with the machine; accuracies should stay at
their maxima in stub mode. Record real-model reports next to this page when
comparing models.

## Extending

Scenarios live in `scripts/memory-eval/scenarios.js`: add an event with its
`retains` fragments, or a probe with `target`, `reads`, retrieval `facts`
(needles that must reach the context), and a `rubric`. The harness
(`scripts/memory-eval/harness.js`) and the CLI (`scripts/memory-eval.js`)
stay generic; add a dimension name to `STORY.dimensions` so the catalog test
keeps coverage honest.
