# ArchGuard import extractor disagreement corpus v1

<!-- ctr-key: CTR-E15-F02-T06 -->

The [fixture](../../fixtures/evaluation/import-extractor-disagreement-corpus-v1/corpus.json)
pairs synthetic, decoded Madge and dependency-cruiser inventories for
[`compareImportExtractorAgreement`](../architecture/import-extractor-agreement.md).
Run the offline replay from the repository root with Node 24 and dependencies installed.

```sh
pnpm --filter @ctr/evidence exec vitest run test/import-extractor-disagreement-corpus.test.ts --maxWorkers=1
```

## Six available comparisons

| Case                          | Expected differences                                                                                            |
| ----------------------------- | --------------------------------------------------------------------------------------------------------------- |
| `equal-count-swapped-targets` | Each graph has three edges. Swapping the targets of two callers produces four directional differences.          |
| `reversed-cycle-edge`         | Reversing `c.ts → a.ts` in a three-module cycle produces two distinct directed edges, one missing on each side. |
| `isolated-module-omitted`     | Madge omits `unused.ts`. All edges still agree.                                                                 |
| `omitted-module-and-edges`    | Madge omits `data.ts`. The two repeated imports with different targets contribute one edge difference per side. |
| `duplicate-references`        | Each side repeats a different reference. The distinct edges agree.                                              |
| `reordered-match`             | The same modules and imports appear in different orders. Both difference lists are empty.                       |

The replay matches each observation to at most one hand-written label in its case.
Module identities include the path and `missingFrom`. Edge identities include
the ordered source and target paths and `missingFrom`. The two matching cases
can contribute false positives. Reversing input order provides an additional
check without counting any pair twice.

| Local observation     | True positives | False positives | False negatives |  Precision |     Recall |
| --------------------- | -------------: | --------------: | --------------: | ---------: | ---------: |
| Missing module        |              2 |               0 |               0 | 2/2 (1.00) | 2/2 (1.00) |
| Missing directed edge |              8 |               0 |               0 | 8/8 (1.00) | 8/8 (1.00) |

Changing only `missingFrom` on a copy of the cycle's `c.ts → a.ts` label
produces seven matches, one extra and one miss. Edge precision and recall
both drop to 7/8. Repeating one module observation separately lowers module
precision to 2/3 while recall stays at 2/2.

## Six unavailable comparisons

All six pairs share the visible `app.ts → log.ts` edge. Each extractor has a
case with an unresolved local import and another with incomplete extraction.
The remaining cases cover a stale Madge revision and a missing dependency-cruiser
report module. Dependency-cruiser must report every file in the declared scope,
including isolated files. All six return `available: false`, the exact labeled
reason and empty difference lists. They contribute to neither denominator.

The replay runs neither extractor. The caller supplies the dependency-cruiser
revision binding. These `static_tool` results measure only the helper on this
fixture. Extractor accuracy and provenance remain unverified. External
ArchGuard evaluation, per-agent quality floors and release gates remain unchanged.
