# SignalWatch log array consumer bounds corpus v1

Run from the repository root with Node 24 and dependencies installed.

```sh
pnpm --filter @ctr/evidence exec vitest run test/log-array-consumer-bounds-corpus.test.ts --maxWorkers=1 --disableConsoleIntercept
```

The [versioned fixture](../../fixtures/evaluation/log-array-consumer-bounds-corpus-v1/corpus.json)
contains five seeded revisions and three clean controls. Each has hand-written
labels prepared before replay. For the `batch` event, both readers consume
`request.items` and `response.items`. The indexer accepts 1 through 4 items and
the original pager accepts 0 through 3. In the sibling case, an empty request
array fails only for the indexer and a four-item response array fails only for
the pager.

## Checking the labels

The test enumerates concrete arrays of lengths 0 through 6, covering every
declared producer range. For each consumer, path and direction it looks for
a rejected example after the change and checks that no example failed in that
direction before. The shortest such array must match the hand-written witness.
Optional omission has no length. Making a field optional alone stays clean,
while allowing a present `[]` on that optional field breaks the indexer's minimum.

Clean means no new incompatibility. Reaching an inclusive endpoint is safe.
Widening an already excessive maximum from 5 to 6 adds no new upper violation.
Another case retains a pager mismatch while introducing both directions for the
indexer on the same path.

[The comparator](../architecture/log-consumer-array-cardinality.md) takes one set
of consumer requirements. The simultaneous edit widens the response range from
2–3 to 1–4 and changes the pager limits to 2–5. The scored comparison uses the
revised limits on both producer versions, so `[1]` is too short. A separate
unscored replay under the old limits flags four items as too long.

## Local results

The suite requires complete `static_tool` results from
`compareLogConsumerArrayCardinality` and scores only `newly-incompatible`
diagnostics. Each observation consumes at most one label matching case ID,
event, full path segments, consumer ID, schema version, direction and state.
Precision divides matches by observations and recall divides matches by labels.

| Replay                             | Matches | Extras | Misses | Precision | Recall |
| ---------------------------------- | ------: | -----: | -----: | --------: | -----: |
| Original                           |       8 |      0 |      0 |      1.00 |   1.00 |
| Swap sibling paths in one case     |       6 |      2 |      2 |      0.75 |   0.75 |
| Swap consumer IDs in the same case |       6 |      2 |      2 |      0.75 |   0.75 |

Replacing one of two observations with a duplicate also leaves one extra and
one miss. These results cover synthetic, complete, finite declarations only.
They do not measure unbounded or missing observations, consumer handling of
absence, live logs, extraction or full agent quality. External evaluation,
owner-set quality targets and regression gates remain outside this replay.
