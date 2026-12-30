---
'@ctr/worker': patch
---

Reject padded delivery attempt and unresolved request identities so malformed
history cannot split one delivery's attempt count.
