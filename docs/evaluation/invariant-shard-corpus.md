# SpecTrace invariant shard corpus

`invariant-shard-corpus-v1` is a synthetic offline replay for
`evaluateSpecTraceParameterizedInvariant`. Its hand-labeled roster assigns each
case to an invariant by exact normalized JUnit classname and displayed name. Both
invariant rosters reuse the displayed name `calculates total` across suites, so a
name alone cannot select a case or invariant.

The corpus replays the same observations as split shards and as one recombined
shard, moves a failure between two classes while keeping its displayed name,
replays an overlapping shard, and checks a corrected head with an unrelated
failure. It also passes an old-head report against the corrected scope and
requires rejection. The overlap replay keeps `duplicate`, `contradictory`,
`missing`, and `skipped` case states separate. Only a single failed observation
for a roster identity contributes a promotion.

The split-shard hand labels expect two promotions, identified by the pair
`invariantId/caseId`: `invoice-total/invoice-usd` and
`tax-rounding/tax-eur`. The replay yields 2 true positives, 0 false positives,
and 0 false negatives: precision 1.00 and recall 1.00. Recombining the shards
preserves these two pairs. Moving the invoice failure promotes the EUR case
instead, and an intentionally changed hand label makes the parity assertion
fail.

Run the focused test from the repository root:

```bash
pnpm --filter @ctr/evidence exec vitest run test/invariant-shard-corpus.test.ts --maxWorkers=1
```

These counts measure only this small synthetic corpus and the existing offline
evaluator. They do not establish external report authenticity, execution or
snapshot completeness, and they set no production quality floor.
