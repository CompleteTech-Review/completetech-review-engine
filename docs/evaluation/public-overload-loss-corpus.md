# ReleaseGuard public overload loss corpus v1

`fixtures/evaluation/public-overload-loss-corpus-v1/corpus.json` contains
synthetic caller-normalized inventories for `compareReleaseOverloadLoss`. The
scorable cases cover a retained function losing one overload while retaining its
implementation signature, a constructor losing two overloads, declaration
reordering without loss, a corrected version preserving all overloads, and one
signature identity repeated under another package subpath. Labels include the
full package, subpath, exported name, callable kind, lost signature identity,
remaining-alternatives flag, and evidence level.

The Vitest replay matches labels one to one by all diagnostic fields. Its local
result is 4 true positives, 0 false positives, and 0 false negatives, for
precision 1.00 (4 / 4) and recall 1.00 (4 / 4). A deliberately wrong expected
signature identity has the same count as the actual result but scores 0 true
positives, 1 false positive, and 1 false negative. The incomplete inventory and
ambiguous extraction cases remain inconclusive, are asserted separately, and do
not enter the precision or recall denominators.

Run the replay from the repository root with Node 24 and dependencies installed:

```sh
pnpm --filter @ctr/evidence exec vitest run test/public-overload-loss-corpus.test.ts --maxWorkers=1
```

These are local measurements on a small synthetic corpus. The inputs are already
normalized observations: this evaluation does not compile declarations, execute
packages, extract source signatures, establish inventory completeness, or verify
assignability. It does not establish live ReleaseGuard quality or set a release
threshold. Production code, external evaluation repositories, and release gates
are unchanged.
