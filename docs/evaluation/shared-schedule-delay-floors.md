# Shared schedule retry delay floors v1

[`fixtures/evaluation/shared-schedule-delay-floors-v1/corpus.json`](../../fixtures/evaluation/shared-schedule-delay-floors-v1/corpus.json)
replays normalized inputs through `assessRetryDelayFloors`. A single schedule is
referenced by error classes in two policies. Their minimum waits differ, and one
class is terminal. The shared schedule includes ranges entirely below a floor,
ranges whose upper bound equals a floor, a lower bound equal to a floor, and
entries missing each bound.

The Vitest replay matches policy, error class, retry ordinal, and certainty
one to one. It records 10 determinate true positives, 0 extras, and 0 misses:
local precision is `10/10 = 1.00` and recall is `10/10 = 1.00`. Six unknown
results caused by absent lower or upper bounds are counted separately from those
metrics. The terminal class is also represented independently. Equality at the
lower bound meets the floor; equality only at the upper bound remains
`may-retry-too-early`, so it receives no guaranteed-violation credit.

The attribution control swaps the labels for two ordinals while retaining the
same aggregate certainty counts. Exact one-to-one matching then reports 8 true
positives, 2 extras, and 2 misses. This confirms policy and error-class
attribution cannot borrow results from another class.

Run the focused replay from the repository root with Node 24 and dependencies
installed:

```sh
pnpm --filter @ctr/evidence exec vitest run test/shared-schedule-delay-floors.test.ts --maxWorkers=1
```

The fixture is synthetic and offline. It measures this local checker replay; it
does not change production code, external corpora, or owner-approved floors, and
does not establish a per-agent release gate or live model quality.
