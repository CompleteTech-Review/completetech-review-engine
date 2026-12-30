# SpecTrace artifact association corpus v1

This offline corpus exercises `evaluateSpecTraceCiWithArtifacts` with fictional
tenant, repository, revision, invariant and artifact identifiers. Each JUnit XML
string is normalized in its own call before the production artifact-link adapter
receives it. The seeded revision has two `billing` reports with the same case
name and opposite outcomes. Their explicit artifact links associate the failing
case with `invoice-total` and the passing case with `duplicate-guard`; only
`invoice-total` is eligible for `test_reproduced` promotion. Reversing report order
preserves that result. The corrected revision changes the failing case to passed,
and an independently labeled clean revision also produces no promoted finding.

The test matches full invariant labels one to one. Across the three revision
cases, local replay yields 1 true positive, 0 false positives and 0 misses:
precision 1.0 and recall 1.0. Perturbing the expected invariant label yields 0
true positives, 1 false positive and 1 miss (precision and recall 0). Unmatched
artifact links are rejected, skipped cases do not promote findings, stale
inventory scope is rejected, and repeated links to one artifact case are
rejected. An incomplete snapshot is reported separately and is excluded from
the scored revision cases; the unscored count is 1.

From the repository root with Node 24 and dependencies installed, replay with:

```sh
pnpm --filter @ctr/evidence exec vitest run test/spec-artifact-association-corpus.test.ts --maxWorkers=1 --reporter=verbose
```

These local corpus scores measure artifact-to-case association and promotion
behavior on the listed inputs only. They do not verify an external inventory
authorization source, customer test execution, inventory completeness, a live
SpecTrace workflow, a per-agent quality floor, or the companion evaluation
repository. They add no production gate, companion data or CI policy.
