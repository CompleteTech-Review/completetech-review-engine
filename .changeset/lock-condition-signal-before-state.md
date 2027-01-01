---
'@ctr/evidence': minor
---

Add bounded model evidence for newly reachable producer paths that signal condition waiters, release the guard, and only then update the predicate without a further notification.
