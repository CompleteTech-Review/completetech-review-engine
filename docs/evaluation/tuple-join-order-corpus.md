# SignalWatch tuple join order corpus v1

`fixtures/evaluation/tuple-join-order-corpus-v1/corpus.json` contains eight synthetic
revision pairs for [`compareLogConsumerTupleOrder`](../architecture/log-consumer-tuple-order.md).
The first two compare the same base with different heads. Gateway, worker and
ledger declare the same required components of `payment` v2 under different field
names. In `worker-reordered`, worker swaps request and attempt. In
`gateway-and-worker-reordered`, gateway makes the same swap as worker. Ledger
keeps the original order in both cases.

Each cell in the last two columns lists the one-based positions that disagree
after selecting the consumer's fields. Worker's optional trace field never counts
toward a position.

| Consumer   | Producers (left / right) | Selected fields in base order    | Worker changed | Gateway and worker changed |
| ---------- | ------------------------ | -------------------------------- | -------------- | -------------------------- |
| latency    | gateway / worker         | tenant, request, attempt         | 2, 3           | none                       |
| detail     | gateway / worker         | tenant, request, region, attempt | 2, 4           | none                       |
| routing    | gateway / worker         | tenant, request                  | none           | none                       |
| audit      | worker / ledger          | request, region, attempt         | 1, 3           | 1, 3                       |
| settlement | ledger / gateway         | request, attempt                 | none           | 1, 2                       |

Four complete controls produce no findings. `matching-reorder` isolates a pair
that changes together. `unrelated-optional-field-moved` moves only trace.
`preexisting-mismatch` preserves a disagreement from the base.
`other-event-version-reordered` swaps fields only in v1 while the join selects v2.

## Scoring and results

The suite pins the version and exact set of unique case IDs. It matches outputs
one to one against independently written labels within each case, first as whole
consumer diagnostics and then as individual positions. Each position retains the
code, consumer ID and schema version, event and version, ordered producer IDs,
position, both component IDs, field names and both head locations (path, line
and column). Worker appears on both sides of different joins, and its path, lines
and columns change between revisions.

| Unit across six scored cases | True positives | Extras | Misses | Precision | Recall |
| ---------------------------- | -------------: | -----: | -----: | --------: | -----: |
| Consumer findings            |              5 |      0 |      0 |      1.00 |   1.00 |
| Field positions              |             10 |      0 |      0 |      1.00 |   1.00 |

One case (`incomplete-head`) returned only `inconclusive` because evidence was
unavailable. One case (`duplicate-consumer-rejected`) threw `invalid input`.
Both are excluded from the rates and the clean controls.

Changing one expected consumer, position or worker source line in
`worker-reordered` yields five matches, one miss and one extra each time.
Repeating an output adds one extra. The suite also checks input immutability
and stable results when producer, event and consumer lists are reversed.

Run from the repository root with Node 24 and installed dependencies.

```sh
pnpm --filter @ctr/evidence exec vitest run test/tuple-join-order-corpus.test.ts --maxWorkers=1
```

This offline evaluation measures only the comparator on normalized declarations.
It leaves production code, external datasets, CI gates and quality floors unchanged.
Full SignalWatch replay and an owner-set quality target remain open.
