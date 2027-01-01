# Cargo reachable versions corpus v1

The six synthetic PRs in
`fixtures/evaluation/cargo-reachable-versions-v1/corpus.json` exercise the
internal [Cargo version split adapter](../architecture/cargo-workspace-version-split.md).
Each PR supplies two decoded metadata graphs, a changed workspace member and a
hand-written label. The test simulates trusted tool observations with matching
target and feature selections so the adapter can compare the graphs.

## What distinguishes the cases

In all three defects, `app` reaches only `codec` 1.0.0 in base and gains 2.0.0
through `bridge` in head. The renamed edges `legacy`, `compat` and `wire` all
refer to `codec` from the same source. Only `tools` reaches 3.0.0.

- `split-blue` and `split-green` have identical package inventories. The
  `wire` edge selects a different 2.0.0 package ID in each PR.
- `split-shortcut` reaches the same package IDs as `split-blue`. Both retain
  `old-a` and `old-b` for 1.0.0, but the direct path now ends at `old-a`.

The three clean labels mean that the changed member gains no new split.

- In `other-member-only`, the changed member is `tools`. It switches IDs within
  1.0.0 while only `app` gains 2.0.0.
- In `already-split`, `app` goes from two versions to three. The adapter counts
  one pre-existing split and reports no new one.
- In `coordinated-upgrade`, both members move all paths to 2.0.0. Two package
  IDs still represent one version.

## Local measurement

Run from the repository root with Node 24 and dependencies installed.

```sh
pnpm --filter @ctr/evidence exec vitest run test/cargo-reachable-versions-corpus.test.ts --maxWorkers=1 --disableConsoleIntercept
```

Vitest checks the inventory and complete comparison for each PR. Scoring
matches each predicted split to at most one label in the same PR, including
name, source, base and head versions, all package IDs, shortest paths and edge
names. Precision divides matches by predictions and recall divides matches by
labels, summed across PRs.

| Predictions                    | Matches | Extras | Misses | Precision | Recall |
| ------------------------------ | ------: | -----: | -----: | --------: | -----: |
| Adapter output                 |       3 |      0 |      0 |      1.00 |   1.00 |
| Duplicate one split            |       3 |      1 |      0 |       3/4 |   1.00 |
| Drop one split                 |       2 |      0 |      1 |      1.00 |    2/3 |
| Duplicate one and drop another |       2 |      1 |      1 |       2/3 |    2/3 |

Moving a result to a clean PR or substituting another graph's witness also
produced one extra and one miss. These scores cover only the offline adapter.
The run did not invoke Cargo, authenticate metadata, assess compatibility or
evaluate the full ArchGuard agent. External corpus replay, an owner-approved
quality floor and a regression gate remain open.
