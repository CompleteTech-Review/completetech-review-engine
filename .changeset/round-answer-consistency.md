---
'@ctr/planner': patch
---

Snapshot validated interview questions and options once in `composeInterviewRound`
so the displayed body, returned metadata, option map, and suggested `/answer`
example stay consistent, while rejecting sparse collections and non-string option
keys.
