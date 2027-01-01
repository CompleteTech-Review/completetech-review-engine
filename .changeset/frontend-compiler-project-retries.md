---
'@ctr/evidence': patch
---

Add an internal offline selection step before `evaluateFrontendTscDiagnostics` for CI matrix retries that rerun only some TypeScript projects, binding reports and verified diagnostic links to explicit current attempt identities.
