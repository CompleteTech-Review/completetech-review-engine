---
'@ctr/planner': patch
---

Add a private offline label conflict handoff that evaluates approved labels with `planLabelAdditions` against the same complete repository inventory used by `planObjectDiff`, returning explicit unresolved conflicts before releasing executable entries to the paced write driver.
