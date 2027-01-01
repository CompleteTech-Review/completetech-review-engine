# Dependency manifest membership corpus v1

The synthetic cases in
`fixtures/evaluation/manifest-membership-corpus-v1/corpus.json` replay one trusted
revision through `normalizeDependencyReviewDelta` and
`buildDependencyManifestFanout`. The primary case has one addition shared by two
workspaces, a simultaneous removal, and a repeated input row. The clean case changes
a similarly named package in a separate revision. Expected labels are independently
authored membership tuples containing source, ecosystem, package name, version,
action, and manifest path; fanout groups are flattened to the same tuple shape.

Labels are matched one to one, so duplicate observations cannot inflate scores. The
four labeled memberships score 4 true positives, 0 extras, and 0 misses: fixture
precision 1.00 and recall 1.00. The test also verifies that reversing input rows
preserves membership, an omitted workspace label produces a spurious result, an
omitted observed workspace produces a miss, and a synthetic extra path lowers
precision. Incomplete inventory is asserted separately as `inconclusive`; its
visible membership does not enter the score.

From the repository root, with Node 24 and dependencies installed, run:

```sh
pnpm --filter @ctr/evidence exec vitest run test/manifest-membership-corpus.test.ts --maxWorkers=1 --disableConsoleIntercept
```

These scores describe only the listed normalized synthetic observations. They do not
measure provider decoding, inventory completeness, vulnerability status, upgrade
evidence, advisories, analyzer behavior, or real repositories. No production
threshold is established.
