# Spend gate bounded monotonicity

`packages/core/test/spend-gate-monotonicity.test.ts` checks the existing
`evaluateSpendGate` against an independently calculated intersection of permitted
costs. Its deterministic matrix combines reserved and closed reservation states,
reservation headroom, optional run, daily and monthly headroom, and next-call
maximums. It includes exact fits, zero-cost calls, exhausted bounds, and values at
and immediately below `Number.MAX_SAFE_INTEGER`.

The paired cases lower each finite bound and confirm that a denial stays denied.
They then raise one bound and confirm every other reason from the original denial
remains. Representative denials are converted with `budgetStateFromGate` and passed
through `computeAgentDecision`, `deriveWorkflowState`, and
`mapWorkflowStateToCheck`; none produces an `APPROVE` review event, including in
fail-open mapping mode.

This is a deterministic local check of the pure gate and existing decision helpers.
It does not claim atomic reservation, concurrent ledger enforcement, runtime
provider behavior, pricing correctness, database behavior, or a customer cap
policy. Those remain outside this verification.
