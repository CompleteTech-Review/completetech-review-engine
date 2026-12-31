# Log consumer impact corpus v1

The five synthetic revisions in
`fixtures/evaluation/log-consumer-impact-corpus-v1/corpus.json` replay the real
`compareLogConsumerContracts` helper. Separate revisions remove `latency_ms`, make
it nullable, and delete the `request` event. The cases include two consumers that
depend on different fields of the same event, a consumer that accepts nullable
values, a stale consumer schema version with an existing mismatch, and an incomplete
inventory that must remain inconclusive.

Run from the repository root with Node 24 and installed dependencies:

```sh
pnpm --filter @ctr/evidence exec vitest run test/log-consumer-impact-corpus.test.ts --maxWorkers=1 --reporter=verbose
```

The replay matches each diagnostic as a full label: diagnostic class, consumer ID,
consumer schema version, event, field and compatibility state. Labels are matched
one to one, so misses and extras are counted, and a diagnostic attributed to the
wrong consumer is an extra plus a miss. The test deliberately changes the expected
consumer once and verifies that this scores zero true positives, one extra and one
miss.

Across the four complete comparisons there are five labeled observations, five
true positives, zero extras and zero misses. Precision is 5/(5+0) = 1.00 and recall
is 5/(5+0) = 1.00. The incomplete inventory is explicitly inconclusive and excluded
from both rates; it is not counted as a clean result. These are exact-match results
on this small synthetic corpus, not a production quality estimate or an official
evaluation floor. The corpus does not exercise live log emission, runtime consumer
behavior, repository discovery, or incomplete consumer inventories beyond the
inconclusive contract case. Official gates, production behavior and companion
repositories are outside this evaluation.
