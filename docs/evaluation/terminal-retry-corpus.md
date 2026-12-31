# ResilienceGuard terminal retry corpus v1

`fixtures/evaluation/terminal-retry-corpus-v1/corpus.json` contains seven
synthetic, caller-normalized revision pairs for scoring `diffRetryTaxonomy` with
independently authored literal labels. The cases cover:

- a newly listed terminal error (`newly-listed-terminal-error`),
- a previously retryable error reclassified as terminal while two policies share
  it (`reclassified-shared-error`),
- a policy introduced at the head revision with a terminal retry
  (`new-policy-terminal-retry`),
- an unchanged preexisting terminal retry (`unchanged-preexisting-violation`),
- a repaired revision that removes the terminal retry (`repaired-revision`),
- a conflicting head classification kept inconclusive
  (`conflicting-classification-inconclusive`), and
- an inconsistent revision binding rejected with `invalid normalized input`
  (`inconsistent-revision-binding-rejected`).

The Vitest suite requires this exact set of unique case IDs and matches each
attribution one to one by reason (`code`), policy (`policyId`), error (`error`),
head source coordinates (`repository`, `revision`, `path`, `line`), and
`evidenceLevel`. On the five scored cases, `diffRetryTaxonomy` produces 4 true
positives, 0 extras, and 0 misses (precision 1, recall 1). The conflicting
classification case is scored separately as 1 inconclusive attribution (1/1
precision and recall), and the inconsistent revision binding is rejected
separately (1 rejected case) and excluded from precision and recall.

The suite also reverses `before.policies` and `after.policies` for each scored
case to confirm diagnostics and scores remain stable under policy reordering,
checks that inputs are not mutated, and mutates one expected head source line to
verify that a changed label yields 1 miss and 1 extra (precision 0, recall 0).

Run from the repository root with Node 24 and dependencies installed:

```sh
pnpm --filter @ctr/evidence exec vitest run test/terminal-retry-corpus.test.ts --maxWorkers=1
```

This corpus is strictly synthetic and offline. It does not touch production
code, external datasets, or release thresholds, and it does not measure live
model quality, authenticate GitHub revisions, or establish a CI quality floor.
