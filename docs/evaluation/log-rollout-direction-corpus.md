# Structured log rollout direction corpus v1

`fixtures/evaluation/log-rollout-direction-corpus-v1/corpus.json` contains
fictional, hand-labeled contract revisions and pinned reader requirements. The
focused replay calls `compareLogProducerCompatibility` for older emitters and
`compareLogConsumerContracts` for consumers. The forward revision makes optional,
nullable `request.note` required and non-null, adds required `request.source`, and
makes `request.id` optional. Labels include both producer diagnostics for `note`,
the newly required `source`, the new incompatibility for `reader-nonnull` on `id`,
and the still-existing missing `retired` field for that reader. `reader-nullable`
does not require non-null values. Reversing the revisions makes `id` newly required
for older producers and restores its guarantee for the non-null reader. An
incomplete inventory is inconclusive for both comparisons.

From the repository root, with Node 24 and dependencies installed, run:

```sh
pnpm --filter @ctr/evidence exec vitest run test/log-rollout-direction-corpus.test.ts --maxWorkers=1 --disableConsoleIntercept
```

The replay matches full diagnostics one to one per case and requires the exact case
set. Across complete forward and reversed cases, producer regressions measured 4
true positives, 0 extras and 0 misses (precision 1, recall 1). Newly incompatible
consumers measured 1 true positive, 0 extras and 0 misses (precision 1, recall 1).
Preexisting consumer mismatches were counted separately: 1 true positive, 0 extras
and 0 misses (precision 1, recall 1). Changing a producer field label yields an
extra and a miss, demonstrating that label drift fails the score check.

These counts measure only the existing offline comparators on this small synthetic
contract corpus. They do not measure inventory extraction, actual emitters or
readers, model quality, production compatibility, or a per-agent quality floor.
The external evaluation dataset, replay through the broader harness, and owner
decisions on any quality floor or regression gate remain open.
