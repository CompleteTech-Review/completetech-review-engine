# ArchGuard nested Go import boundaries v1

The [versioned fixture](../../fixtures/evaluation/go-nested-boundary-corpus-v1/corpus.json)
supplies synthetic decoded package inventories to
[`compareGoInternalImportBoundaries`](../architecture/go-internal-import-boundary.md).
The replay runs offline without invoking Go.

## Direct imports

Paths below are relative to `example.org/shop`. The target
`pay/internal/card/internal/codec` has two enclosing scopes, `pay` and
`pay/internal/card`. The fixture follows the direct import through four comparisons.

| Case                    | Importer of `codec` after the edit | Expected result for `codec`                                                                 |
| ----------------------- | ---------------------------------- | ------------------------------------------------------------------------------------------- |
| `both-to-outer-only`    | `pay/internal/cards/api`           | Moving from `pay/internal/card/api` to sibling `cards` introduces only the inner violation. |
| `outer-only-to-outside` | `payout/api`                       | The importer changes again. Both violations are new, even though the import appears twice.  |
| `outside-retained`      | `payout/api`                       | Both violations persist, one per boundary.                                                  |
| `return-inside-both`    | `pay/internal/card/api`            | The importer is inside both scopes. The comparison is clean.                                |

The first three cases also retain an inner violation from `pay/internal/cards/api`
to `pay/internal/card/internal/schema`. The last removes that edge. Neither
`cards` nor `payout` qualifies for a scope by sharing its name prefix.

## Local results

The replay matches each hand-written label once by case ID, importer, target,
boundary and status (`new` for an introduced violation or `persistent`).
The four complete cases yielded three new and five persistent violations.

| Scoring check         | Matches | Extras | Misses |  Precision |     Recall |
| --------------------- | ------: | -----: | -----: | ---------: | ---------: |
| Original labels       |       8 |      0 |      0 | 8/8 = 1.00 | 8/8 = 1.00 |
| One corrupted label   |       7 |      1 |      1 |        7/8 |        7/8 |
| One extra observation |       8 |      1 |      0 |        8/9 |        8/8 |

Changing the importer, target, boundary or status separately gave the same
corruption result. Replacing the outer boundary with the inner one duplicated
an existing label, which could match only one observation.

Two unavailable cases are excluded from both denominators. In
`unconfirmed-target`, the importer names a target absent from the confirmed
module inventory. In `incomplete-list`, the otherwise clean inventory has
`complete: false`. Each returned `inconclusive` with no verdict when placed
on either side of the comparison.

These scores cover only this synthetic replay. The `static_tool` evidence
ceiling establishes no tool provenance. External evaluations, ArchGuard
quality floors and regression gates remain unchanged.

Run from the repository root with Node 24 and dependencies installed.

```sh
pnpm --filter @ctr/evidence exec vitest run test/go-nested-boundary-corpus.test.ts --maxWorkers=1
```
