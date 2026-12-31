# ModelGuard scalar output enum corpus v1

The versioned synthetic fixture at `fixtures/evaluation/scalar-output-enum-corpus-v1/corpus.json` covers equal-size replacement, pure widening, narrowing, reordered values, constraint removal, simultaneous edits to two properties, and a malformed mixed enum beside a legitimate change. Expected labels are authored in the fixture and describe the property, comparator-reported direction, removed and newly admitted counts, and whether the enum constraint is present. Enum members are synthetic markers; the replay checks that neither diagnostics nor its measured report disclose them.

Run this focused replay from the repository root with Node 24 and installed dependencies:

```sh
pnpm --filter @ctr/evidence exec vitest run test/scalar-output-enum-corpus.test.ts --maxWorkers=1 --disableConsoleIntercept
```

The test requires the exact seven case IDs and matches observations to labels one to one. Six supported observations yield 6 true positives, 0 false positives and 0 misses: local precision is 6 / (6 + 0) = 1 and recall is 6 / (6 + 0) = 1. The reordered-values case is the one supported clean case. The malformed mixed enum is inconclusive and excluded from clean-case totals and scoring. A deliberately wrong property label produces 0 true positives, 1 false positive and 1 miss.

These local counts measure only replay of `compareOutputEnumDelta` from `@ctr/evidence` on this synthetic corpus. They do not evaluate schema extraction, model quality, runtime validation or real review outcomes. No external evaluation, quality floor or CI gate is changed; those remain open for their owners.
