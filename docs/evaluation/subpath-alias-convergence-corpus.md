# Release subpath alias convergence corpus v1

The four synthetic cases in
`fixtures/evaluation/subpath-alias-convergence-corpus-v1/corpus.json` exercise
[`compareReleaseSubpathTargetCollisions`](../architecture/release-subpath-target-collisions.md).
Each case has complete before and after inventories and a hand-written list of
expected groups recorded before replay.

| Case                             | Expected routing                                                                                                                                                                                             |
| -------------------------------- | ------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------ |
| `import-only-merge`              | Only `node-import` merges the read aliases (`./decode`, `./parse`) and write aliases (`./encode`, `./print`) into `dist/shared.js`. Under `node-require` the two pairs stay separate.                        |
| `browser-merge-with-split-alias` | Only `browser-import` moves the write pair onto the read pair's existing target. A third write alias, `./stringify`, stays behind. The `node-import` pairs stay separate.                                    |
| `unchanged-aliases`              | The established read pair keeps its target. The new `./format` and previously unresolved `./legacy` join it without contributing a prior target. The new resolution for `./encode` is unknown. No collision. |
| `separate-packages`              | Two packages route to the same relative file under one profile. No collision.                                                                                                                                |

## Local replay

From the repository root with Node 24 and dependencies installed, run

```sh
pnpm --filter @ctr/evidence exec vitest run test/subpath-alias-convergence-corpus.test.ts --maxWorkers=1 --disableConsoleIntercept
```

The test independently checks the labels by matching package, conditions profile
and subpath across inventories. It retains only entries resolved on both sides,
partitions them by prior target within each package and profile, then splits
each partition by new target. A destination qualifies when at least two prior
partitions contribute members. The replay checks the complete sorted member
list, each member's prior target and after file and line, and the sorted list of
distinct prior targets. Reversing the inventories must preserve the result.

One observation is a whole collision group in its case, including package,
profile, destination and all attribution. Each exact match consumes one label.
The replay measured 2 true positives, 0 false positives and 0 false negatives.
Precision was 1.00 (2 of 2 reported groups) and recall was 1.00 (2 of 2 labeled
groups). Both clean cases returned empty lists. Duplicating a group added one
false positive. Swapping either the source locations or the prior targets of
`./decode` and `./encode` in the first group produced one false positive and
one miss, reducing both scores to 0.50.

These results cover only the supplied normalized inventories. The replay does
not resolve packages, inspect packed files, prove API breakage or measure live
ReleaseGuard performance. External evaluations, per-agent quality floors and
regression gates remain unchanged.
