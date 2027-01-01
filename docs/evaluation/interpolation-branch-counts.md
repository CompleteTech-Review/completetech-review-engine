# i18next interpolation branch count corpus

`interpolation-branch-counts-v1` is a fictional, versioned local replay set for
`compareI18nextInterpolationCounts`. The cases move repeated interpolation
occurrences between explicitly paired branches and between variables within one
branch while preserving the variable set and total occurrence count. They also
cover reused message names in separate namespaces, reordered text, empty and
literal-only messages, an incomplete inventory, and unsupported dynamic syntax.

Expected observations are hand-labeled by namespace, message, branch, variable,
and source and target counts. The Vitest replay requires exact case coverage and
one-to-one multiset matching. It checks that a wrong branch label fails, that
incomplete inventory and unresolved syntax remain distinct, and that serialized
diagnostics omit synthetic message bodies.

Local replay:

```bash
pnpm --filter @ctr/evidence exec vitest run test/interpolation-branch-counts.test.ts --maxWorkers=1
```

Measured scope: the five labeled count-change observations in the five
determinate cases have precision 1.0 (5 true positives, 0 false positives) and
recall 1.0 (5 true positives, 0 false negatives). The reordered and empty
controls contribute no observations. The incomplete-inventory case and the
unresolved-syntax case are reported separately as indeterminate; neither is
included in the precision or recall denominator. These synthetic fixture
measurements do not establish repository-wide performance or an owner-approved
quality floor. The corpus does not evaluate external extraction, runtime
translation behavior, or production LocaleGuard integration.
