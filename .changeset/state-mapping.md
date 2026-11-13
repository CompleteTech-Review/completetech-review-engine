---
'@ctr/core': minor
'@ctr/review': minor
---

Add the workflow-state to GitHub check-conclusion/review-event mapping with
`fail_closed`, `fail_open` and `fail_closed_for_mandatory`. The default is
`fail_closed`; optional incomplete/failed work can fail open only when the selected mode
allows it, required work never does, and blocking findings, disputes and explicit human
review always remain blocking.
Review events default to `COMMENT`; `APPROVE` and `REQUEST_CHANGES` require the explicit
`state_driven` policy (preview/test opt-in; ADR 0003 / #249 remains open). The dry-run
payload records the requested and effective failure mode and the review-event policy.
