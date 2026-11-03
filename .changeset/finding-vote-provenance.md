---
'@ctr/db': patch
---

Cover finding-vote invocation provenance and isolate the finding retention path. A vote
may link only to a model invocation from the same review run; an invocation with a null
review run and a cross-run invocation are rejected, while a same-run invocation from a
different agent manifest is accepted and documented as advisory. Add a finding-only
tenant-deletion test that asserts the finding-to-tenant `ON DELETE RESTRICT` edge
independently of the ledger append-only guard, and rename the owning-manifest mismatch
case.
