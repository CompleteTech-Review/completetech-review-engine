---
'@ctr/evidence': patch
---

Add an internal helper to detect framework ESLint processor coverage losses for
embedded script and template blocks inside retained component files using
normalized file coverage, explicit stable block identities, source block
presence evidence, `selectFrameworkLintRules`, and `projectFrameworkLintEvidence`.
