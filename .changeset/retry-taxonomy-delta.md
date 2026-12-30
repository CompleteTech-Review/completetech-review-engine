---
'@ctr/evidence': patch
---

Compare complete retry policy and error taxonomy snapshots to identify newly
introduced terminal retry diagnostics. Require each policy's retry list to be
explicit so an unavailable list cannot appear empty.
