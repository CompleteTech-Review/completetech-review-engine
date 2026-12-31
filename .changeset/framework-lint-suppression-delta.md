---
'@ctr/evidence': patch
---

Add an internal helper to compare resolved versus explicitly suppressed
framework lint diagnostics using `projectFrameworkLintEvidence` and a bounded
caller-supplied suppression location inventory, excluding justification text.
