---
'@ctr/worker': patch
---

Pass failed scheduled sweep reports and their delivery errors to a required error handler so callers can surface or retry them.
