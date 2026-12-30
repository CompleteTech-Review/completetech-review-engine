# Shared-state lock coverage corpus v1

`fixtures/evaluation/shared-lock-corpus-v1/corpus.json` contains fictional,
caller-normalized before and after access observations. It covers a lost common
lock, a retained protecting lock, two readers, equal source-style names assigned
to separate storage identities, a corrected head, unknown lock coverage, and two
pairs that share a writer. The two shared-writer pairs have different outcomes,
so a finding for one site pair cannot stand in for the other.

The Vitest case labels are authored independently as exact state and stable site
pairs. Head locations are asserted separately against the after observations.
Matching is one to one, and the test changes a label deliberately to show that a
wrong state or pair produces a false positive and a miss. The recorded comparison
has 2 true positives, 0 false positives and 0 misses: precision 1.0 and recall
1.0. Six cases are scoreable; the unknown-lock-coverage case is reported
separately as unavailable because the comparison is inconclusive.

Run from the repository root with Node 24 and dependencies installed:

```sh
pnpm --filter @ctr/evidence exec vitest run test/shared-lock-corpus.test.ts --maxWorkers=1
```

These values describe this constructed fixture and the offline comparison
function. They do not measure model or production detector quality, establish a
quality floor, run concurrent programs, reproduce a race, or set CI policy. The
report and findings retain the `model_inferred` evidence ceiling.
