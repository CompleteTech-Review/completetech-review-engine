---
'@ctr/worker': patch
---

Capture and validate the full bounded delivery listing inside each app's failure boundary before recording observations, rejecting non-boolean completeness flags, sparse lists, unreadable fields, and invalid metadata matching the GitHub client contract.
