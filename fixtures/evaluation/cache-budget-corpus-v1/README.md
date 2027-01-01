# ScaleArchitect Cache Budget Corpus v1

Versioned offline evaluation corpus for `reviewCacheCapacity`
([`packages/evidence/src/cache-capacity-review.ts`](../../../packages/evidence/src/cache-capacity-review.ts)).

## Layout

- `corpus.json` (`version: 1`) — caller-normalized declaration and byte-budget
  inputs only.
- `expected.json` (`version: 1`) — independently authored expected labels, kept
  separate from fixture inputs and computed results.
- Replay and scoring test:
  [`packages/evidence/test/cache-budget-corpus.test.ts`](../../../packages/evidence/test/cache-budget-corpus.test.ts).

## Cases

| Case ID                               | Kind           | What it exercises                                                                         |
| ------------------------------------- | -------------- | ----------------------------------------------------------------------------------------- |
| `prod-excess-staging-within-budget`   | excess         | `session-cache` exceeds its budget in `prod` while remaining within budget in `staging`.  |
| `corrected-prod-revision`             | corrected      | Follow-up revision bringing `prod` `session-cache` back within its explicit byte budget.  |
| `exact-boundary-bytes`                | exact-boundary | Exact matches at `268435456` bytes and `0` bytes; retains `model_inferred` evidence.      |
| `missing-declaration`                 | unavailable    | Explicit budget with no matching declaration (`missing-declaration`).                     |
| `conflicting-budgets`                 | unavailable    | Two conflicting budgets for the same `(environment, resource)` pair.                      |
| `unknown-limit`                       | unavailable    | Declared limit with `state: "unknown"`; must not be compared as zero.                     |
| `multi-resource-excess`               | excess         | One-byte excess in `prod`, exact boundary in `eu-prod`, strictly within budget in `staging`. |
| `independent-clean-change`            | clean          | Distinct resources and environments that are strictly within their explicit byte budgets. |

## Replay

Run the corpus test from the repository root with one worker:

```bash
pnpm --filter @ctr/evidence exec vitest run --maxWorkers=1 test/cache-budget-corpus.test.ts
```

The test:

1. Validates that `corpus.json` and `expected.json` share version `1` and rejects
   missing or repeated case IDs in either file.
2. Runs `reviewCacheCapacity` on every case in `corpus.json` without mutating
   expected labels.
3. Asserts that every observation — including definite `over-budget` and
   `exact-budget` comparisons — retains `evidenceLevel: "model_inferred"`.
4. Verifies source coordinates (`role`, `file`, `line`) separately from excess
   labels.
5. Tracks unavailable comparisons (`missing-declaration`,
   `conflicting-requirements`, `limit-not-comparable`) separately as unscored
   cases.
6. Scores `over-budget` excess observations strictly by `(environment, resource)`,
   consuming each expected label at most once, and reports precision, recall,
   true positives, false positives, misses, and unscored cases.
7. Verifies that the scorer detects a wrong label and counts duplicate actual
   observations as false positives.

## Limitations

- **No approved floor or gate change:** These local offline results cannot
  establish an approved per-agent evaluation floor or change the external
  evaluation gate.
- **Model-inferred evidence only:** `reviewCacheCapacity` emits
  `evidenceLevel: "model_inferred"` even for definite byte comparisons because
  it operates on caller-normalized snapshots rather than live runtime telemetry
  or verified parser output.
- **Scope:** Fixtures contain synthetic normalized inputs only. They do not
  replay raw repository diffs, YAML parsers, or the full multi-agent pipeline
  (`completetech-review-evals` replay `#409`, owner quality targets `#413`, and
  specialist inputs `#527` / `#528` remain outside this offline corpus).
