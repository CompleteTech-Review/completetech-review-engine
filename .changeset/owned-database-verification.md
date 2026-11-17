---
'@ctr/db': patch
---

Add `verify:owned`, a local database gate launcher that owns its temporary root and
disposable cluster, removes cluster data after every outcome, retains bounded redacted
evidence, and reports filesystem space, inodes and user quota separately.
