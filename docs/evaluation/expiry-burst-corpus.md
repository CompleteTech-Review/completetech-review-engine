# ScaleArchitect cache expiry burst corpus v1

The [fixture](../../fixtures/evaluation/expiry-burst-corpus-v1/corpus.json)
contains six fictional PR heads. Each supplies a complete schedule relative to
one time origin. Each entry represents a cohort of keys, with its position as
the line in a synthetic per-cache file. A null offset means unknown timing.
The replay passes all caches in a head together to the existing
[offline reviewer](../architecture/cache-expiry-concentration.md).

## Independent labels

Each cache allows six expirations in any five seconds. The replay checks the
handwritten labels by expanding each known cohort into one event per key and
counting events in every interval `[s, s + 5)` from second zero through the last
expiry. The first maximum wins a tie. The witness starts at the first expiry in
that interval, since shifting the start to that event cannot lose any keys.

| PR head            | Expected result                                                                                                                                                                                                       |
| ------------------ | --------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------- |
| `cross-bucket`     | Production catalog has five keys in each fixed bucket, but seven in `[4, 9)`. Staging catalog and production search stay below capacity.                                                                              |
| `simultaneous`     | Three staging catalog cohorts expire at second 2, totaling eight in `[2, 7)`.                                                                                                                                         |
| `staggered-repair` | Moving the same cohorts to seconds 2, 5 and 10 lowers the peak to five.                                                                                                                                               |
| `one-window-apart` | Four keys at second 2 and four at second 7 give a peak of four.                                                                                                                                                       |
| `at-capacity`      | Six keys in `[0, 5)` exactly meet the limit. The next three expire at second 5.                                                                                                                                       |
| `mixed-timing`     | Staging search peaks at eight in both `[1, 6)` and `[4, 9)`. Production catalog peaks at nine in `[5, 10)`. Production search has an untimed cohort and must report only `timing-unknown`, without a peak or witness. |

## Local replay

Run from the repository root with Node 24 and dependencies installed.

```sh
pnpm --filter @ctr/evidence exec vitest run test/expiry-burst-corpus.test.ts --maxWorkers=1
```

Within each PR, the test matches `capacity-exceeded` observations one to one by
environment and resource. A duplicate costs one false positive. A wrong scope
costs one false positive and one miss. Separate assertions check the exact peak,
witness bounds, cohort count and sources, including after reversing the input.

Of ten scoped caches, four exceed capacity, four have headroom, one reaches
capacity exactly and one has unknown timing. The unknown cache contributes
neither a clean result nor a scored violation. Three PRs are entirely clean.
The local replay measured **4 true positives, 0 false positives and 0 misses**.
Precision was `TP / (TP + FP) = 4/4 = 1.00` and recall was
`TP / (TP + misses) = 4/4 = 1.00`.

These results describe only the synthetic schedules and the offline helper.
They establish no live cache performance, specialist quality floor or release
gate. External corpus publication and model evaluation remain separate work.
