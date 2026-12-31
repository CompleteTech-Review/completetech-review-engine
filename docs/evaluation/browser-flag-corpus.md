# PlatformScout browser flag corpus

[The versioned fixture](../../fixtures/evaluation/browser-flag-corpus-v1/corpus.json)
replays seven synthetic PRs through
[`findBrowserFlagDependencies`](../architecture/browser-flag-dependency.md).
Every table row says `supported`. The card, menu and tooltip use `css.anchor`
on two fictional Northstar targets. Version `1` starts with no enabled flags.
Version `1.0` enables `anchor-layout`. The version strings identify distinct targets.

## Cases

| PR                        | Expected outcome                                                                                                                            |
| ------------------------- | ------------------------------------------------------------------------------------------------------------------------------------------- |
| `introduced-flag`         | Moving from `compat-1` to `compat-2` adds the `anchor-layout` requirement. All three usages become gated on `1` and remain usable on `1.0`. |
| `two-required-flags`      | With `compat-dual`, all three usages lack both `anchor-layout` and `anchor-scroll` on `1`. Each lacks only `anchor-scroll` on `1.0`.        |
| `flag-removal`            | Comparing the gated head with `compat-3` removes the requirement for all six pairs, including the three with the flag enabled.              |
| `explicitly-enabled`      | Both targets explicitly enable the flag required by `compat-2`. All six pairs satisfy it.                                                   |
| `missing-before-revision` | The base table lacks its revision. All six potentially new gates remain indeterminate.                                                      |
| `missing-after-revision`  | The head table lacks its revision. All six pairs remain indeterminate.                                                                      |
| `corrected-head`          | Comparing the original base with the corrected head at `compat-3` gives unconditional support throughout and no new gates.                  |

## Local replay

Run from the repository root with one worker.

```bash
pnpm --filter @ctr/evidence exec vitest run test/browser-flag-corpus.test.ts --maxWorkers=1
```

The test matches each `newDependencies` entry to at most one hand-written label
by case, usage ID, feature, browser, version and exact missing flag set. Flag
order is irrelevant. It checks enabled, removed and indeterminate results
separately. The 12 indeterminate pairs carry `missing-table-revision` and
contribute no positive labels. A spurious new dependency in any case counts
as a false positive.

The replay found **9 true positives, 0 false positives and 0 false negatives**.
Precision was **9/9 (1.00)** and recall was **9/9 (1.00)**. Changing only the
menu label from `1` to `1.0` in `introduced-flag` keeps three feature occurrences
but yields two matches, one extra and one miss. Dropping one missing flag also
spoils a match. A duplicate prediction counts as an extra.

Separate assertions check both checker versions, the `static_tool` evidence
level and both table revisions, including nulls. For each reported pair the
test checks the base and head repository, revision, path and line against the
usage ID in each snapshot. This includes a moved card file and two different
lines in the same overlay file.

These results cover only the synthetic offline inputs. The replay uses no
browser, external service or live agent. It sets no release floor or manifest
gate and makes no claim about real browser support.
