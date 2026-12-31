# ShipReady readiness and required-check explanation cross-check

`packages/review/test/readiness-explanation-crosscheck.test.ts` composes the
committed `fixtures/evaluation/readiness-policy-v1.json` inputs through
`computeAgentDecision`, `deriveWorkflowState`, and `createShipReadySummary`,
then passes each summary to `explainShipReadyWithRequiredChecks` with local
synthetic readers. One fixture case from each of the `pass`, `advisory`, `block`,
`inconclusive`, and `fail_closed` families is crossed with ready, failed, pending,
and unavailable required checks.

The test pins workflow state, blocking and human-review flags, specialist coverage,
and the required-check status and buckets independently. A ready check set beside
missing required specialist work confirms that clean checks cannot approve an
incomplete policy result. A changed head during collection on the blocking case
confirms revalidation reports uncertainty while preserving the blocking summary.
All readers are injected local functions; the test makes no network calls.

## Offline replay

From the repository root, run:

```bash
pnpm --filter @ctr/review exec vitest run test/readiness-explanation-crosscheck.test.ts --maxWorkers=1
```

This is deterministic presentation and composition evidence against the committed
synthetic policy fixture. It does not establish live GitHub reader authorization,
visibility, atomic snapshots, production behavior, provider quality, or publication
behavior. The policy fixture's model quality remains unmeasured.
