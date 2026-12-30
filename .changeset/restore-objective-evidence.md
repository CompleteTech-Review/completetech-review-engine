---
'@ctr/review': patch
---

Add an offline `normalizeRestoreObjectiveEvidence` adapter in `@ctr/review` that
validates synthetic restore drill measurements against caller-supplied RTO/RPO
objectives in explicit integer units and projects them through
`evaluateRecoveryGuardEvidence` and `recoveryGuardCiEvidenceText` without
modifying the shared PipelineGuard evaluator.
