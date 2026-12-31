# DataGuard sequence increment direction corpus v1

The [fictional corpus](../../fixtures/evaluation/sequence-increment-direction-corpus-v1/corpus.json)
contains eight scored comparisons for `compareMigrationSequenceSteps`. Seven of ten
retained sequences change. One reverses direction and shrinks its step, so it
contributes two diagnostics. Three sequences stay clean, including a change to
start and bounds alone and an unchanged `archive.ticket_seq` alongside changes to
the same name in two other schemas.

The replay checks each authored label with `BigInt`. A negative product means
a reversal. Magnitudes differ when the new step equals neither the old step nor
its negation. This distinguishes `9007199254740992` and `9007199254740993` in
both directions even though JavaScript `Number` rounds them to the same value.

Each match consumes one expected diagnostic in its case, including the code,
schema, name, both step snapshots and source coordinates. The local run measured
**precision 8/8 = 1.00** and **recall 8/8 = 1.00** with eight true positives,
zero false positives and zero false negatives. Changing one expected schema
produced one extra and one miss. Duplicate predictions and labels counted
separately.

Three inputs stay outside the score. Unknown steps before, after or on both
sides yielded three sequence-level inconclusive results. An incomplete inventory
yielded one inconclusive comparison. The comparator rejected a zero step.

Run from the repository root with Node 24 and dependencies installed.

```sh
pnpm --filter @ctr/evidence exec vitest run test/sequence-increment-direction-corpus.test.ts --maxWorkers=1 --reporter=verbose
```

These results cover normalized inventories only. The replay runs no SQL and
leaves the external corpus, per-agent quality floor and release gates unchanged.
