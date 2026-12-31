# RecoveryGuard pgBackRest retention corpus v1

The two fictional inputs in
`fixtures/evaluation/pgbackrest-retention-corpus-v1/corpus.json` replay the actual
`compareBackupRetention` helper across successive normalized configurations. The
explicit requirements label newly unmet coverage, a persistent shortfall, recovery,
and a sufficient assessment that becomes unknown when its declaration disappears.
A second resource uses the same 5-to-3 declared counts with a higher requirement
(6 instead of 4), which keeps it a persistent shortfall while the first resource
becomes newly unmet.
A clean control declares exactly its required count on both revisions. The second
case reverses requirement and declaration order to check that all four groups remain
separate and stable.

From the repository root, with Node 24 and dependencies installed, run:

```sh
pnpm --filter @ctr/evidence exec vitest run test/pgbackrest-retention-corpus.test.ts --maxWorkers=1 --reporter=verbose
```

The replay requires the exact two unique case IDs and matches full before/after
assessments one to one in each result group. The expected-identity mutation scores
one extra and one miss. Across the two complete comparisons, local counts are two
newly unmet, four persistent shortfalls, two recoveries, and two newly unknown labels;
all groups have zero extras and zero misses. There are zero inconclusive cases.
Newly unknown is a labeled configuration transition, not an inconclusive evaluation.
All assessments and reports remain `model_inferred`.

These local counts describe only the supplied fictional configurations and this
helper's deterministic output. They do not measure agent precision or recall, set a
quality threshold, or establish backup execution, successful backups, recoverability,
restore success, or release readiness. Production code, external evaluations,
quality thresholds, and release gates are unchanged.
