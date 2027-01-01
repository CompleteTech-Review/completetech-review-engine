# RaceWatch multi-lock witness corpus v1

[The fixture](../../fixtures/evaluation/multi-lock-witness-corpus-v1/corpus.json)
describes seven fictional PR heads. Each observation names the actor, the lock
it holds, the lock it acquires next and the file and line of that acquisition.
The hand-written `expectedComponents` labels are independent of
[`findLockCycleWitnesses`](../architecture/lock-cycle-witnesses.md).

| PR head            | Qualifying components | Reason                                                                                                                 |
| ------------------ | --------------------: | ---------------------------------------------------------------------------------------------------------------------- |
| Disjoint cycles    |                     2 | Invoice processing and parcel dispatch use separate sets of locks.                                                     |
| Alternative routes |                     1 | Both paths from catalog to report return through batch. Either four-lock cycle witnesses the same five-lock component. |
| Repeated edges     |                     1 | Rebuild supplies a second actor on the cache-to-index edge. Duplicate observations add no components.                  |
| Single actor       |                     0 | Refresh alone supplies all three directions.                                                                           |
| Acyclic fork       |                     0 | The export paths rejoin at a sink with no return edge.                                                                 |
| Isolated inversion |                     0 | The [two-lock check](../architecture/lock-order-inversions.md) covers this pair.                                       |
| Repaired order     |                     0 | Acquiring cache before shard removes the return edge.                                                                  |

The replay matches each finding once by PR and the full set of locks in the
strongly connected component. It checks that the witness visits at least three
distinct locks without repetition and uses at least two actors. Each step,
including the return to the first lock, must match a single observation in that
PR on direction, actor, path and line. Reversing the input order must preserve
the result.

The local replay matched **4 components with 0 false positives and 0 misses**.
Precision and recall were both **1.0**. Separate controls reject an invented
shortcut, reordered edges and altered acquisition details. Reporting one
component twice in place of the two disjoint components yields one false
positive and one miss.

Run from the repository root with Node 24 and dependencies installed.

```sh
pnpm --filter @ctr/evidence exec vitest run test/multi-lock-witness-corpus.test.ts --maxWorkers=1 --reporter=verbose
```

These scores describe only the synthetic observations. The replay runs offline
and retains the advisory `model_inferred` evidence level. It executes no
concurrent program and makes no claim about runtime deadlock. It sets no
RaceWatch release floor or prompt or manifest regression gate.
