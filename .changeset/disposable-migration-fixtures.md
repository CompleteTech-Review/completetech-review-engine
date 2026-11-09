---
'@ctr/db': patch
---

Restore the caller's search path after running migrations, and add test-only disposable migration rollback and catalog comparison infrastructure. Callers that need a particular search path must set it themselves.
