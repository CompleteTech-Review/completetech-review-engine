# ModelGuard branch intersection corpus v1

The [synthetic PRs](../../fixtures/evaluation/branch-intersection-corpus-v1/corpus.json)
exercise [ModelGuard's offline overlap check](../architecture/model-output-branch-overlap.md).
Each case supplies the decoded `oneOf` schema at the proposed revision. Four
defect cases and three clean cases cover 17 branch pairs.

- Both branches in `shared-discriminator` accept `{"kind":"credit"}`. The repair
  in `separated-discriminators` removes only `credit` from the second enum.
- In `exclusive-required-keys`, both branches accept the same discriminator
  but each requires a key the other forbids. In `incompatible-required-values`,
  the required revisions differ in type, the number `1` versus the string `"1"`.
- In `optional-only`, the discriminator enums are disjoint but both branches
  allow omission of every key. Their only common object is `{}`.
- In `mixed-pairs`, branches 0 and 2 are duplicates despite different property,
  required and enum orders. Each overlaps partially with branch 1. With the
  order `[3, 2, 0, 1]`, the duplicate moves to (1, 2) and the partial overlaps
  move to (1, 3) and (2, 3). The receipt branch stays disjoint.

## Independent labels and local measurements

The [test](../../packages/evidence/test/branch-intersection-corpus.test.ts)
enumerates each closed branch separately, taking every combination of typed
enum values and allowing absence for optional properties. For every pair it
compares the resulting objects. Equal sets establish a duplicate here. Unequal
sets with a common object establish a partial overlap. Each hand-written
witness must belong to both sets and have the minimum number of keys. The
detector reports only the sorted names of those keys.

The replay matches findings one to one by case ID, both zero-based indices
and category. Each reordered pair counts in its own case. A wrong index,
category or case costs one extra and one miss. Repeating a match costs one
extra. Clean cases can contribute extras.

| Category        | True positives | False positives | False negatives | Precision | Recall |
| --------------- | -------------: | --------------: | --------------: | --------: | -----: |
| Duplicate       |              2 |               0 |               0 |       2/2 |    2/2 |
| Partial overlap |              6 |               0 |               0 |       6/6 |    6/6 |
| Overall         |              8 |               0 |               0 |      1.00 |   1.00 |

Two unsupported inputs are excluded from both rates and the clean count.
An open third branch following an overlapping pair and a property without
an enum each produce one `inconclusive` diagnostic and no pair findings.

Run the replay from the repository root with Node 24 and dependencies installed.

```sh
pnpm --filter @ctr/evidence exec vitest run test/branch-intersection-corpus.test.ts --maxWorkers=1
```

These are local `model_inferred` results for `inspectModelOutputBranchOverlaps`
on the listed schemas only. The replay contacts no external service and
measures neither live model behavior nor runtime output validation. It sets
no release floor and leaves manifest and prompt regression policy unchanged.
