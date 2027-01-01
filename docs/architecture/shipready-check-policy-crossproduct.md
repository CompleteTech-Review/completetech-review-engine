# ShipReady policy and required-check cross-product

The local deterministic corpus in
`packages/review/test/shipready-check-policy-crossproduct.test.ts` composes
`computeAgentDecision`, `deriveWorkflowState`, and `createShipReadySummary`
with `explainShipReadyWithRequiredChecks`. Its five policy examples are passing,
advisory, blocking, inconclusive, and fail-closed (a missing required specialist).
Each is crossed with missing, pending, failed, passing, and unavailable required
check evidence, for 25 combinations.

The test asserts the summary policy axis and the check evidence axis separately
against explicit fixture expectations. It also checks schema validity, sanitized
check text, and that the helper preserves the summary's state, blocker and
incomplete lists, specialist coverage, and human-review flag. A green check
therefore cannot clear a specialist blocker, while a missing required check
remains explicit alongside an otherwise approved summary.

This matrix verifies composition and reporting only. It uses local readers and
synthetic findings, does not call GitHub, and does not change policy precedence
or activate a gate. Unavailable check evidence stays `unknown`; it is not
interpreted as proof that a check is missing.
