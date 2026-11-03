---
'@ctr/core': minor
'@ctr/review': minor
---

Add the seven product workflow states and derive them from the deterministic agent
decision plus mandatory specialist results. Required specialist failures produce
`failed`; missing or skipped required specialists produce `incomplete`; blocking
findings produce `changes_requested`; disputes, human review, advisory notes and
approval are represented distinctly.
