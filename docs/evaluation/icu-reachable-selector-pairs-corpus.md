# LocaleGuard reachable ICU selector pairs v1

[Ten synthetic cases](../../fixtures/evaluation/icu-reachable-selector-pairs-corpus-v1/corpus.json)
replay [`compareIcuSelectPluralCrossProduct`](../architecture/icu-select-plural-cross-product.md)
on parsed observations. Every checked message has identical source and target
selector inventories, counting occurrences by argument kind, name and selector.
Only the enclosing branches can reveal where a pair went missing.

Run from the repository root with Node 24 and installed dependencies.

```sh
pnpm --filter @ctr/evidence exec vitest run test/icu-reachable-selector-pairs-corpus.test.ts test/icu-select-plural-cross-product.test.ts --maxWorkers=1 --reporter=verbose
```

## What the labels test

Each hand-authored `missing-combination` label identifies a message, ordered
selector path, select value and nested target plural selector. The matcher
consumes each label once within its case. Reordering diagnostics has no effect.
A duplicate diagnostic counts as a false positive.

| Case                   | Expected missing pairs                                                        |
| ---------------------- | ----------------------------------------------------------------------------- |
| `cardinal-swap`        | `inbox.total` loses `staff/one` and `other/few`                               |
| `mapped-few-misplaced` | `team.invites` loses `staff/few` under the supplied one-to-many map           |
| `exact-swap`           | `cart.items` loses `member/=0` and `other/=1` despite retaining both literals |
| `ordinal-move`         | `race.place` loses `coach/two` from `selectordinal`                           |
| `sibling-transfer`     | `digest.summary` loses `staff/one` only under `select:format=compact`         |

The first four cases use the root path `[]`. The last reuses `audience` and
`count` under both formats. Moving just the expected path to
`select:format=other` leaves one unmatched diagnostic and one missed label.
This deliberate error is outside the measured replay.

Three checked controls emitted no diagnostics. In `sparse-reordered`, two
audiences and three categories yield only four observed pairs. Neither
`staff/few` nor `other/one` occurs on either side, so neither is required.
In `mapped-few-restored`, staff gets both `one` and `few` for source `one`,
while source `few` maps to `other` for guests. These mappings are synthetic.
`ordinal-exact-reordered` preserves the literal `=1` and ordinal categories
when both branch levels change order.

## Local measurement

The eight checked cases produced seven true positives, zero false positives
and zero false negatives. Precision was **7/7 (100%)** of reported missing
pairs. Recall was **7/7 (100%)** of labeled missing pairs. Clean cases
contribute any extra reports to the precision denominator. The unsupported
target and unavailable source each produced an inconclusive diagnostic.
Both are excluded from the clean count and both denominators.

This replay measures structural evidence at `static_tool` on this fixture only.
It cannot establish runtime reachability, translation quality, CLDR correctness
or agent performance. The external evaluation corpus, owner decision on a
quality floor and release gates remain separate work for #569.
