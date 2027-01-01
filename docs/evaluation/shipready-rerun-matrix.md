# ShipReady rerun matrix

`packages/review/test/shipready-rerun-matrix.test.ts` runs a synthetic, table driven corpus through `assessRequiredChecksWithRuleRevalidation` using only local readers. It covers an app scoped requirement alongside an unrestricted same name requirement from another ruleset, agreeing reruns, pending and terminal conflicts, a missing integration with a separate failing requirement, duplicate run IDs, and a rules change during collection. Every case checks readiness and each returned requirement's full ruleset provenance and classification.

The corpus also reverses the requirements and runs for an agreeing rerun case. The result is unchanged because a requirement is matched against the complete inventory and all matching run classifications must agree. The assessor therefore cannot pick a winner by arrival order: run ordering is not a trustworthy signal of recency, and doing so would turn conflicting evidence into an arbitrary pass or failure. Conflicting classifications remain unknown; a duplicate ID or changed rules snapshot makes the complete assessment unknown with no partial evidence.

These tests validate the existing local assessment policy. They do not make GitHub requests or establish live reader authorization or API behavior.
