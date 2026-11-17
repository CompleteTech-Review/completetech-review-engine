---
'@ctr/db': patch
---

Add `verify:owned`, a local database gate launcher that owns its temporary root and
disposable cluster, removes cluster data after every outcome, retains bounded redacted
evidence, and reports filesystem space, inodes and user quota separately. The temporary root
preflight accounts for the gate's full socket nesting, cleanup never removes a directory that
still holds a cluster root at any depth, and the per-phase deadline is configurable with
`--phase-timeout-minutes`.
