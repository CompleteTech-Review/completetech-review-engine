# ARIA error target corpus v1

The synthetic cases in
`fixtures/evaluation/aria-error-target-corpus-v1/corpus.json` replay
`inspectAriaErrorMessageLinks` against independently written result and observation
labels. Before this corpus was added, the inspector already resolved a target in the
same document and tree scope, isolated equal IDs by tree scope, treated explicit
`aria-invalid="false"` as valid, and kept missing targets in incomplete or dynamic
inventories unknown. The replay adds exact-location coverage for duplicate targets,
same IDs in separate documents, a target present only in another document, and a
second invalid control using a valid shared target.

Run from the repository root with Node 24 and dependencies installed:

```sh
pnpm --filter @ctr/evidence exec vitest run test/aria-error-target-corpus.test.ts --maxWorkers=1 --reporter=verbose
```

The three definite defects (one scope-local missing target and two duplicate or
missing references) matched one to one: 3 true positives, 0 extras and 0 misses,
for fixture precision 1.00 and recall 1.00. Two references remain unavailable: one
in a dynamically populated document and one in an incomplete tree. They do not
contribute to the definite-defect score. A deliberately changed control location
keeps the observation count at three but scores one extra and one miss.

These counts describe only this normalized synthetic corpus. They do not certify
accessibility, assess browser behavior or source extraction, and set no quality
floor.
