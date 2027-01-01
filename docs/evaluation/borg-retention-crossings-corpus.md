# Borg retention crossing evaluation corpus

[`fixtures/evaluation/borg-retention-crossings-v1/corpus.json`](../../fixtures/evaluation/borg-retention-crossings-v1/corpus.json)
contains six hand-labeled synthetic PR comparisons for the existing internal
`compareBorgArchiveRegressions` entry point. The structure follows the local
AccessFirst baseline corpus example: a fixed versioned case inventory, clean
controls, independent expected results, and checks that a label error changes
measured scores.

The cases cover one retained scope dropping below its explicit minimum beside a
healthy sibling, complete disappearance, a changed selector, an incomplete head,
an unchanged shortfall, and a healthy clean control. Full regression labels
include repository, series, selector, interval, and both source inventories.
Selector uncertainty is asserted separately with the candidate selector and
source assessment. Only confirmed regression labels enter scoring; matching is
one to one and scoped within each PR.

Run from the repository root with Node 24 and pnpm:

```sh
pnpm --filter @ctr/evidence exec vitest run test/borg-retention-crossings-corpus.test.ts --maxWorkers=1 --disableConsoleIntercept
```

The focused run passed: 3 true positives, 0 false positives, 0 misses, precision
1.00 and recall 1.00. Injecting a duplicate prediction gives precision 0.75 and
recall 1.00; dropping one true prediction gives precision 1.00 and recall 0.67.
All six case IDs and the exact complete regression and uncertainty inventories
are asserted.

This is a small local replay of caller-normalized synthetic data. It does not
validate source extraction, real Borg configuration semantics, archive existence,
backup success, pruning, or recoverability. The selector case is represented as
uncertainty, not a confirmed selector equivalence. The local corpus does not
establish an owner-set retention floor or external evaluation result. Production,
external corpora, and owner-set floors remain unchanged.
