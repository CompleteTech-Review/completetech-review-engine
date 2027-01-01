# ModelGuard contains count intervals v1

The [fictional corpus](../../fixtures/evaluation/contains-count-intervals-corpus-v1/corpus.json)
supplies before and after constraints for a `badges` array of strings. The replay
uses JSON Schema 2020-12 and counts only `"sun"`. For each supported pair it
enumerates all 31 arrays of length zero through four over `"sun"` and `"moon"`.
Each witness must fail the old count rule and pass the new one.

An omitted minimum defaults to one when `contains` is present. Lowering it to
zero admits `["moon"]`. Widening exactly two matches to one through three admits
both `["sun", "moon"]` and `["sun", "sun", "moon", "sun"]`. Removing `contains`
can also admit both extremes, but yields one removal diagnostic. Without
`contains`, count bounds have no effect.

## Results

Seven positive and seven clean pairs produced **8 true positives, 0 false
positives and 0 false negatives**. Precision and recall were both **8/8 = 1.00**.
The replay matches each diagnostic once by case, path segments, code, explicit
bounds and evidence level. Changing one expected implicit minimum to an explicit
one gave 7 matches, 1 false positive and 1 miss. Duplicate observations and
labels also count separately.

A dialect mismatch, a changed predicate and an impossible interval each returned
`inconclusive`. All three were excluded from scoring and the clean count.
These `model_inferred` results measure only `compareModelOutputContains` on this
bounded sample. They establish no provider behavior, agent quality floor or
release gate.

Run from the repository root with Node 24 and dependencies installed.

```sh
pnpm --filter @ctr/evidence exec vitest run test/contains-count-intervals-corpus.test.ts --maxWorkers=1 --disableConsoleIntercept
```
