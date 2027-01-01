# Log variant combination corpus v1

The versioned synthetic cases in
`fixtures/evaluation/log-variant-combination-corpus-v1/corpus.json` replay
`compareLogConsumerFieldCooccurrence` without log ingestion or service connections.
The hand labels record full diagnostic identities independently of the replay:
diagnostic code, consumer ID, consumer schema version, event, sorted field set,
and whether the mismatch pre-existed or became incompatible in the new version.

The split case retains every individual `request` field while breaking two
overlapping pairs requested by consumer schema versions v1 and v2. The restored
case verifies that adding one combined variant satisfies both consumers. The
nullable case labels an already unsupported pair as an existing mismatch, while
the `response` event has the same field names and must not satisfy the `request`
combination. The incomplete inventory is inconclusive and excluded from scoring.
The replay also permutes fields, variants, consumers, and combinations and
checks that the matched diagnostics remain unchanged.

Run the focused replay from the repository root with Node 24 and installed
dependencies:

```sh
pnpm --filter @ctr/evidence exec vitest run test/log-variant-combination-corpus.test.ts --maxWorkers=1 --reporter=verbose
```

The three complete comparisons contain three labeled diagnostics: three true
positives, zero extras, and zero misses. Local complete-case precision is
3/(3+0) = 1.00 and recall is 3/(3+0) = 1.00. One incomplete case is unavailable
and excluded from both measures. A deliberately corrupted schema-version label
scores one extra and one miss, confirming one-to-one full-identity matching.
These small synthetic replay results are not a production quality estimate or
an official evaluation floor. Runtime behavior, external evaluations, and
quality gates remain unmeasured and unchanged.
