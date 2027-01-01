# CleanCode clone asymmetry corpus v1

The [synthetic PRs](../../fixtures/evaluation/clone-asymmetry-corpus-v1/corpus.json) exercise [clone pair divergence](../architecture/clone-pair-divergence.md). Run the offline replay from the repository root with Node 24 and dependencies installed.

```sh
pnpm --filter @ctr/evidence exec vitest run test/clone-asymmetry-corpus.test.ts --maxWorkers=1 --disableConsoleIntercept
```

Each PR supplies base pairs, occurrence mappings and changed head lines to `compareClonePairDivergence`. The scorer matches each observation to one independently written label in the same PR. Both the changed copy and its unchanged counterpart must match their respective file paths and inclusive mapped head ranges. Each label can earn credit once.

- In `both-copies-moved`, the two copies move to lines 70–74 in different files. Only the web calculation changes. Edits at lines 69 and 75 leave the batch copy intact.
- In `shared-middle-copy`, the edit at line 59 affects two pairs. Both intact counterparts are in the same file at different ranges. Reversed duplicate inputs add no findings.
- The two clean PRs cover coordinated edits to both copies and edits confined to adjacent lines and old coordinates. Neither produced a finding.

| Local replay                                 | True positives | False positives | Misses | Precision |    Recall |
| -------------------------------------------- | -------------: | --------------: | -----: | --------: | --------: |
| Four complete PRs                            |              3 |               0 |      0 |   3/3 = 1 |   3/3 = 1 |
| Reverse all three attributions               |              0 |               3 |      3 |   0/3 = 0 |   0/3 = 0 |
| Repeat one counterpart in the shared-copy PR |              1 |               1 |      1 | 1/2 = 0.5 | 1/2 = 0.5 |

The reversal control swaps the two roles while keeping the same three pairs. The duplicate control preserves the shared edit but loses one distinct counterpart.

Two additional PRs check incomplete results separately. Overlapping head spans return `ambiguous_mapping` and a missing counterpart returns `incomplete_mappings`. Both suppress all findings and count toward neither clean PRs nor scoring.

These measurements cover only the offline helper with supplied mappings and changed lines. The replay runs no scanner, model or external evaluation. It sets no release floor or CI gate. The owner decides the per-agent quality target.
