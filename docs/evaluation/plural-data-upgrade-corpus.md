# LocaleGuard plural data upgrade corpus v1

The [eight fictional cases](../../fixtures/evaluation/plural-data-upgrade-corpus-v1/corpus.json)
replay [`assessIcuCldrUpgradeCoverage`](../architecture/icu-cldr-upgrade-coverage.md)
against parsed messages and local category tables `fiction-1` and `fiction-2`.
No CLDR download or host locale lookup is needed.

Four positive cases cover nested cardinal and ordinal gaps, partial coverage
and a repeated argument. Exact selectors `=0` and `=2` leave `zero` and `two`
uncovered. Adding `two` at `view → team → tickets → one → rank` clears the
ordinal finding. The second clean case only reorders the category sets.
A missing locale and unsupported syntax each produced the expected inconclusive
diagnostic. Both cases stay outside the scores.

Each finding must match one independent label in the same case, including code,
message ID, location, argument, kind, category, full selector path and reason.
Two identical occurrences require two labels.

| Replay                                                           |  TP |  FP |  FN | Precision (TP / (TP + FP)) | Recall (TP / (TP + FN)) |
| ---------------------------------------------------------------- | --: | --: | --: | -------------------------: | ----------------------: |
| Checked cases                                                    |   6 |   0 |   0 |                 6/6 (100%) |              6/6 (100%) |
| Move one expected path from `one` to its covered sibling `other` |   5 |   1 |   1 |                5/6 (83.3%) |             5/6 (83.3%) |

Reproduce from the repository root with Node 24 and dependencies installed.

```sh
pnpm --filter @ctr/evidence exec vitest run test/plural-data-upgrade-corpus.test.ts --maxWorkers=1 --reporter=verbose
```

These results measure the static helper on synthetic data only. The external
evaluation corpus, specialist quality floor and release gates remain separate.
