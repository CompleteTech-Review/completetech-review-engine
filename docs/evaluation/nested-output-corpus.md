# ModelGuard nested output schema corpus v1

The versioned synthetic cases in `fixtures/evaluation/nested-output-corpus-v1/corpus.json` carry expected labels authored independently from comparator output. They cover a missing required child, a field becoming optional, a primitive type change, equal leaf names under sibling objects, a literal dotted property name, a corrected schema pair, and a schema containing unsupported composition. Paths are exact arrays of property name segments, so `['left.value']` is distinct from `['left', 'value']`. The corrected pair records a schema delta; the comparator does not decide whether a schema is correct. No inference or provider request is made.

Run from the repository root with Node 24 and dependencies installed:

```sh
pnpm --filter @ctr/evidence exec vitest run test/nested-output-corpus.test.ts --maxWorkers=1 --disableConsoleIntercept
```

The six case IDs are required exactly. Supported observations match expected labels one to one by case, segment array and change kind. The seven supported labels produced 7 true positives, 0 false positives and 0 misses: precision is 7 / (7 + 0) = 1, and recall is 7 / (7 + 0) = 1. A deliberately dotted replacement for the two-segment `['account', 'id']` label produces 0 true positives, 1 false positive and 1 miss. One unsupported composition case is reported as unavailable and excluded from both metrics. It includes a supported-looking required-child removal, and the test verifies the result contains only `inconclusive`, with no partial delta.

The original flat comparator remains limited to primitive top-level properties; the suite verifies that it returns `inconclusive` for the nested missing-child pair. This small corpus measures only the bounded offline nested comparator on synthetic decoded schema pairs. It does not evaluate schema extraction, model quality, runtime output validation, full ModelGuard behavior or real review outcomes. It sets no quality floor or CI policy; those remain open for their owners.
