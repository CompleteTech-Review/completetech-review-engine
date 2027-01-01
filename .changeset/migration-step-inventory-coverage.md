---
'@ctr/review': patch
---

Add offline migration step inventory coverage wrapper to detect missing expected migrations or steps and reject duplicate expectations, unexpected groups, and mixed scopes before delegating to `assessMigrationStepRetryEvidence`.
