# Architecture and roadmap corpus replay

This evaluation measures `runArchitectureRoadmapSmoke` against the committed
example graph (`docs/examples/workflow-architecture-roadmap-v1.json`) using the
small versioned fictional corpus at
`fixtures/evaluation/roadmap-corpus-replay-v1/corpus.json` and the test suite
`packages/review/test/roadmap-corpus-replay.test.ts`.

## Method

- Each corpus case defines one fictional change, its supplied `projectRecords`,
  an optional simulated specialist failure, and an independently authored
  `expected` label containing the run outcome, ordered `evidenceIds`, ledger
  node statuses, prevented nodes, invoked specialists, and joined assessments.
- Deterministic specialist handlers derive their summaries purely from the
  supplied `change` and ordered `evidence` records:
  - `arch-guard`: `arch-guard | <change.id> | <change.description> | evidence: <id>:<kind>, ...`
  - `spec-trace`: `spec-trace | <change.id> | <id>[<kind>]=<text> ; ...`
- Every case with `outcome: "completed"` is executed twice with explicit gates:
  once with `arch-guard` completing before `spec-trace`, and once with
  `spec-trace` completing before `arch-guard`. Both joined assessments and
  ledger outcomes (`key`, `version`, `contentDigest`, order-independent
  `{ nodeId, status }` records, `graph.completed`, and `graph.prevented`) are
  compared against each other and against the independent label.
- Negative checks verify that deliberately misattributed labels produce misses:
  swapping labels between unrelated changes with identical text, reversing
  expected `evidenceIds`, and mislabeling a failed branch ledger as completed.

## Corpus coverage and results

| Case ID                      | Category                 | Expected outcome | Observed evidence IDs                      | Replay orders checked                  | Result |
| ---------------------------- | ------------------------ | ---------------- | ------------------------------------------ | -------------------------------------- | ------ |
| `identical-text-change-a`    | identical-text-unrelated | completed        | `alpha-issue-1`                            | `arch-guard` first, `spec-trace` first | match  |
| `identical-text-change-b`    | identical-text-unrelated | completed        | `beta-issue-1`, `beta-roadmap-1`           | `arch-guard` first, `spec-trace` first | match  |
| `issue-roadmap-pair`         | issue-roadmap-pair       | completed        | `pair-issue-1`, `pair-roadmap-1`           | `arch-guard` first, `spec-trace` first | match  |
| `corrected-revision-initial` | corrected-revision       | completed        | `rev1-issue-1`                             | `arch-guard` first, `spec-trace` first | match  |
| `corrected-revision-updated` | corrected-revision       | completed        | `rev2-issue-1`, `rev2-roadmap-1`           | `arch-guard` first, `spec-trace` first | match  |
| `missing-linkage`            | missing-linkage          | failed           | none (specialists not invoked)             | single run                             | match  |
| `failed-arch-guard`          | failed-branch            | failed           | `fail-arch-issue-1`, `fail-arch-roadmap-1` | single run                             | match  |
| `failed-spec-trace`          | failed-branch            | failed           | `fail-spec-issue-1`                        | single run                             | match  |

All 8 corpus cases matched their independent labels (8/8). All 5 completed cases
produced identical joined assessments and identical order-independent ledger
outcomes across both completion orders, while recording the expected reversed
trace ordering for `arch-guard` and `spec-trace`. The 3 negative
misattribution checks all produced misses (`matched: false`) with explicit
mismatch reasons.

## Limits

- Offline synthetic fixture only: the corpus contains 8 small fictional cases
  and deterministic stub handlers, not real repositories, live project records,
  or model outputs.
- This evaluation does not implement or verify project/tenant access controls,
  evidence provenance, graph/preset registration, model selection, or
  production policy.
- Exact §14 specification parity, real corpus acceptance, and suitability for
  production strategic changes remain unproven and open.
- Owner decisions remain open on which tenant-authorized issue and roadmap
  sources the preset may read and whether incomplete project evidence should
  block the resulting review.
