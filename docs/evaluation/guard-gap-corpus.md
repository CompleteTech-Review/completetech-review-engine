# Lock guard coverage gap corpus v1

`packages/evidence/test/fixtures/evaluation/guard-gap-corpus-v1/corpus.json` is a
fictional, caller-normalized corpus for `compareLockGuardCoverageGaps`. It exercises
multiple access sites in one operation and state, including newly unprotected sites
beside protected siblings, a moved site whose protection is unchanged, an unrelated
held lock, a pre-existing omission, and independent states at the same source
coordinate. It also includes incomplete lock knowledge and an incomplete snapshot.

Expected labels are authored in the corpus independently of the replay and identify
each gap by operation, state, required lock, and unprotected site ID. Replay matching
is one to one. Source locations, including the protected witness, are compared in a
separate assertion. Four conclusive site labels match: 4 true positives, 0 false
positives, and 0 misses (precision 1.0, recall 1.0). Replacing one result with a
wrong identity produces 3 true positives, 1 false positive, and 1 miss (precision
and recall 0.75). Two cases are unavailable due to incomplete lock knowledge or an
incomplete snapshot and are excluded from those scores.

Run from the repository root with Node 24 and dependencies installed:

```sh
pnpm --filter @ctr/evidence exec vitest run test/guard-gap-corpus.test.ts --maxWorkers=1
```

These metrics describe this constructed fixture and the offline comparator. They do
not measure a live detector, set a quality floor, or establish or reproduce a race.
All comparator findings retain the `model_inferred` evidence ceiling.
