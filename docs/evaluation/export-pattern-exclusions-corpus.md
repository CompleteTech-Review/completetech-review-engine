# ReleaseGuard export pattern exclusions corpus v1

The synthetic fixture at `fixtures/evaluation/export-pattern-exclusions-v1/corpus.json` replays `compareReleaseExportPatternCoverage` against normalized base and head inventories. Its six independently labeled cases cover a specific `null` exclusion inside a surviving wildcard, an exact target override missing from the packed inventory, nested wildcard captures, literal `$&` replacement text, target files moved with public coverage retained, and a clean exact override. The exclusion case also includes a sibling that continues to resolve.

The matching rule uses only the supplied public subpath examples and conditions. Exact mappings outrank wildcard mappings, then the most specific matching wildcard wins; equal-ranked matches are unsupported. A wildcard capture can include nested path segments and is inserted as literal replacement text. Each known base target that has no head target is labeled `lost-exposure`; each resolved head target absent from the head packed-file inventory is labeled `missing-target`, with the selected target retained. These reasons can be evaluated independently.

The Vitest replay matches diagnostics one to one by code, package, subpath, condition, target path when present, and evidence level. The current synthetic corpus scores 5 true positives, 0 false positives and 0 false negatives: precision 1.00 (5/5), recall 1.00 (5/5), and 0 false positives across 2 clean cases. Ambiguous equal-specificity patterns and candidate-work-limit exhaustion are separately asserted as inconclusive and excluded from those denominators.

Run from the repository root with the existing Node 24 and pnpm environment:

```sh
pnpm --filter @ctr/evidence exec vitest run test/export-pattern-exclusions-corpus.test.ts --maxWorkers=1
```

This corpus checks only the listed normalized examples and inventories. It does not enumerate every possible subpath, interpret Node condition ordering or fallback, resolve or execute packages, establish inventory completeness, or measure live ReleaseGuard quality. The candidate limit is 5,000 subpath/condition pairs; exhausted work and unsupported patterns remain uncertainty, not exposure-loss findings. No owner-approved evaluation floor is changed.
