# AccessFirst ARIA label sequence corpus v1

The [six synthetic cases](../../fixtures/evaluation/aria-label-sequence-corpus-v1/corpus.json)
replay [detectAriaLabelOrderChanges](../architecture/aria-label-order-change.md) on
normalized snapshots. The detector already paired hosts by `sourceId` and resolved
`aria-labelledby` references within each document and tree scope. This replay
measures how accurately it reports a different order of the same uniquely
resolved IDs on a retained host.

One host rotates `amount currency period` to `currency period amount` and changes
source file. Two others swap `action` and `item` in opposite directions in the
light and shadow trees of one document. They trade source locations, so pairing
by position would miss both swaps.

The other seven retained hosts test the limits of that classification. One
adds a reference and one removes it while both reverse the shared IDs. One
changes only whitespace and location. Another refers to a target that now
exists only in a different scope. Three comparisons are indeterminate because
of a duplicate target, a scope change or a repeated token. A replacement at
the same location leaves two more hosts unpaired.

## Replay and results

Run from the repository root with Node 24 and dependencies installed.

```sh
pnpm --filter @ctr/evidence exec vitest run test/aria-label-sequence-corpus.test.ts --maxWorkers=1 --reporter=verbose
```

All 11 tests passed. For each of the 10 retained identities the replay checks
status, impact, reason, target changes and both endpoints against an independent
literal label. Each endpoint records the document, scope, path, line, optional
column and ordered tokens. Each reported reorder can match one exact label
in its case, and each label counts once. Precision divides matches by reported
reorders. Recall divides matches by labelled reorders.

| Run                                | Matches | Extras | Misses | Precision | Recall |
| ---------------------------------- | ------: | -----: | -----: | --------: | -----: |
| Corpus v1                          |       3 |      0 |      0 |      1.00 |   1.00 |
| Wrong final order on the rotation  |       2 |      1 |      1 |       2/3 |    2/3 |
| Wrong final column on the rotation |       2 |      1 |      1 |       2/3 |    2/3 |
| One observed swap duplicated       |       3 |      1 |      0 |       3/4 |   1.00 |

The last three runs change one label or observation in memory. These scores
cover only static IDREF order in the supplied snapshots. Spoken output and
accessibility compliance are outside the scope of this replay. External
evaluations and regression gates are unchanged. Setting a per-agent quality
floor remains an owner decision.
