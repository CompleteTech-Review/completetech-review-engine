---
'@ctr/review': patch
---

Require strict boolean `true` for both `complete` source envelopes in `assessRequiredChecks` so malformed completeness values return `unknown` with no fabricated checks.
