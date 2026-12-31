# PolicyAudit license observation corpus v1

This offline evaluation pairs synthetic ScanCode inventory rows with synthetic,
mapped policy observations and projects them through
`projectLicenseControlCoverage`. The partial case leaves `willow-io@1.0.0` without
an observation while `willow-io@2.0.0` remains observed. It includes a repeated
identical observation, an observation for an absent package, and a reviewed package
with no policy observation. The repair case supplies coverage for every reviewed
package version.

Expected labels are authored in the fixture independently of projection output and
identify package name, exact version, coverage state, and policy observation
multiplicity. Stable case IDs are asserted. The evaluator consumes each expected
label at most once and separately reports extras and misses. Duplicate and unmatched
counts are asserted independently. Mismatched snapshot identities must throw before
a projection is returned. Missing observations remain `missing`; policy outcomes
remain their supplied outcomes. These are observation states, not legal conclusions
or determinations of compliance or violation.

From the repository root, with Node 24 and dependencies installed, run:

```sh
pnpm --filter @ctr/evidence exec vitest run test/license-observation-corpus.test.ts --maxWorkers=1 --reporter=verbose
```

The synthetic corpus scores 6 true positives, 0 extras, and 0 misses (precision
1.00, recall 1.00). A deliberately changed expected version label scores 2 true
positives, 1 extra, and 1 miss (precision 0.67, recall 0.67). This small fixture
measures projection behavior only; it does not evaluate live ScanCode or policy
execution, legal meaning, production accuracy, or release thresholds.
