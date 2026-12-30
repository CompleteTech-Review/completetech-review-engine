# Repeated-read corpus v1

Offline, versioned fixture corpus for evaluating `compareLoopQueryRowLimits` on
caller-normalized read-site inventories. Expected labels are stored separately
from fixture inputs and computed comparator outputs.

## Files

- `corpus.json`: versioned `before` and `after` read-site snapshots for 9 cases:
  - `limit-removed-reused-site-name`: removes a finite row limit in `fn-orders`
    while `fn-invoices` reuses `list-query` unchanged
  - `cap-increased-reused-site-name`: raises a finite row cap in `fn-users`
    while `fn-audit` reuses `list-query` unchanged
  - `moved-read-limit-removed`: tracks a repeated read moved across files and
    lines when its finite limit is removed
  - `decreased-limit-clean`: lowers a finite cap on a repeated read
  - `no-longer-repeated-clean`: changes a read from `repeated` to `single`
  - `corrected-revision-clean`: restores the finite limit in a corrected head
  - `independent-clean-changes`: unrelated clean single-read and unchanged
    repeated-read edits
  - `incomplete-before-inconclusive`: incomplete `before` snapshot
  - `incomplete-after-inconclusive`: incomplete `after` snapshot
- `labels.json`: independently authored expected statuses and exact
  `{ code, functionIdentity, siteIdentity }` diagnostic labels keyed by
  `caseId`.

## Replay

Run from the repository root with Node 24 and workspace dependencies installed:

```sh
pnpm --filter @ctr/evidence exec vitest run test/repeated-read-corpus.test.ts --maxWorkers=1
```

The test validates that `corpus.json` and `labels.json` have matching unique
case IDs, runs `compareLoopQueryRowLimits` on every fixture case, rejects
missing or repeated case IDs in the scorer, matches exact diagnostic labels one
to one, reports precision, recall, and unscored (`inconclusive`) cases, verifies
the `model_inferred` ceiling with no measured-latency claims, and proves the
scorer detects a deliberately wrong label.

Recorded offline result on this fixture:

- 7 scoreable cases, 2 unscored (`inconclusive`) cases
- 3 true positives (`2` `row-limit-removed`, `1` `row-limit-increased`), 0 false
  positives, 0 misses
- precision: `1.0`, recall: `1.0`

## Limitations

- These fixtures are fictional, caller-normalized snapshots. They do not parse,
  store, or execute SQL, and they do not run the PerfLens LLM or pipeline
  harness.
- Every comparator output remains `model_inferred`. Row-limit regressions do not
  measure runtime, latency, or load-test behavior, and outputs must not claim
  measured latency.
- Incomplete inventories return `inconclusive` and are counted as unscored
  rather than clean or regressed.
- These local results cannot establish an approved PerfLens evaluation floor,
  replace the external evaluation corpus (`completetech-review-evals`), or
  change the external evaluation gate.
