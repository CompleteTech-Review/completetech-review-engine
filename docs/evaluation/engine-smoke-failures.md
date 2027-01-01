# Offline engine smoke failure paths

`packages/evaluation/test/engine-smoke-failures.test.ts` exercises the failure paths of
`engineSmokeMain` independently of the elapsed-time checks in
`packages/evaluation/test/engine-smoke.test.ts`.

It drives `engineSmokeMain` with a valid budget (`--budget-ms=30000`) and uses isolated
Vitest module fixtures at the corpus loader (`loadEvaluationCorpus`), mock reviewer
(`runMockReview`), and readiness runner (`evaluateReadinessCorpus`) boundaries. The real
checked-in corpora and readiness fixtures are left untouched.

## What the test proves

For each isolated failure, `engineSmokeMain`:

1. Exits with code `1`.
2. Writes exactly one newline-terminated, parseable JSON failure document matching
   `{ profile: 'offline-engine-smoke-v1', status: 'failed', error: <reason> }`.
3. Reports the existing failure reason for that path:
   - Missing quality corpus (`EvaluationCorpusError('unavailable')`): `execution_failure`,
     without calling `runMockReview` or `evaluateReadinessCorpus`.
   - Empty quality corpus (`cases: []`): `unexecuted_cases`.
   - Exception in `runMockReview` after one successful quality case: `execution_failure`,
     without calling `evaluateReadinessCorpus`.
   - Incomplete readiness count (`cases.length < policyFloor.totalCases`):
     `unexecuted_cases`.
   - Failed readiness `policyFloor.status` when all cases match: `policy_mismatch`.
   - Individual readiness case mismatch (`policyTestcaseStatus: 'mismatched'`) when
     `policyFloor.status` is `'passed'`: `policy_mismatch`.
4. Omits partial quality/readiness scores and raw exception text from its output.
5. Leaves no lingering state: after restoring the real boundary implementations, a clean
   run in the same test immediately exits `0` with the expected report counts.

Run the test from the repository root with a single worker:

```sh
pnpm --filter @ctr/evaluation exec vitest run test/engine-smoke-failures.test.ts --maxWorkers=1
```

## What stays unchanged

Budget checkpoints, CLI syntax, CI workflows, real fixtures, and required-check settings
are unchanged. Wiring a required check on `main` and choosing a CI time budget remain
owner and CI maintainer decisions.
