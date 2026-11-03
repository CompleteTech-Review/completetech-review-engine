---
'@ctr/core': minor
'@ctr/review': minor
---

Add the workflow-state to GitHub check-conclusion/review-event mapping with
`fail_closed`, `fail_open` and `fail_closed_for_mandatory`. The default is
`fail_closed`; incomplete/failed work can fail open only when the selected mode allows
it, while blocking findings, disputes and explicit human review always remain
blocking.
