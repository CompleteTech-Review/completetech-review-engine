# Clone family fragmentation corpus v1

The [synthetic corpus](../../fixtures/evaluation/clone-family-fragmentation-corpus-v1/corpus.json)
pairs six base and head snapshots with hand-written labels. Each case starts with
one connected family. The labels list all base members and group the surviving
members by connectivity on head. Each survivor carries both coordinates in
`path:start-end` form, with inclusive line numbers.

Run the replay from the repository root with Node 24 and dependencies installed.

```sh
pnpm --filter @ctr/evidence exec vitest run test/clone-family-fragmentation-corpus.test.ts --maxWorkers=1 --disableConsoleIntercept
```

| Edit                                       | Expected outcome                                                                                                                   |
| ------------------------------------------ | ---------------------------------------------------------------------------------------------------------------------------------- |
| Delete the bridge between two pairs        | Two groups of two. The same two files occur in each group at distinct ranges.                                                      |
| Replace a bridge with a new block          | One group. The new block connects the two survivors without becoming a survivor.                                                   |
| Explicitly observe a singleton             | A connected pair and a third block listed only in `observedBlocks`.                                                                |
| Remove that third block                    | One connected pair. The file still exists.                                                                                         |
| Remove one member of a pair                | One observed survivor, so no split.                                                                                                |
| Move a block and reuse its old coordinates | The explicit correspondence puts the moved block in a singleton. The other two survivors remain connected through the replacement. |

The replay calls [`detectCloneFamilySplits`](../architecture/clone-family-split.md)
directly. It matches each diagnostic once by case and exact partition, ignoring
group and member order. It checks base, surviving and deleted counts separately.
Reversing the pair lists and swapping endpoints must preserve each result.
Those reruns do not add samples.

## Local results

Three splits matched and all three clean cases returned no diagnostics. With
3 true positives, 0 false positives and 0 misses, precision was **3 / 3 reported
splits = 100%** and recall was **3 / 3 labeled splits = 100%**.

Swapping two same-file blocks between the deleted-bridge groups preserves both
group sizes and all four coordinates. Against that deliberately wrong label,
the single prediction scored 0 matches, 1 false positive and 1 miss. Precision
and recall were each 0 / 1.

The separate rejection set changes one input of the deleted-bridge case at a
time. The `caller_claimed` and `model_inferred` origins each raised
`invalid_provenance`. An incomplete head file inventory raised `invalid_input`.
These three rejections and the wrong-label control are excluded from both
denominators.

This replay measures only the offline helper. The snapshots simulate executed
jscpd reports. No scanner, model or external evaluation ran. The results set
no CleanCode quality floor and change no release gate.
