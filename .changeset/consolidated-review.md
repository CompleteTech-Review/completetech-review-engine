---
'@ctr/review': minor
---

Add a consolidated review summary keyed by run, with a truthful completion state
(`complete`, `awaiting_human`, `incomplete`, `failed`), finding counts, the emitted
review event/check conclusion, and the failure-mode policy. The review body now states
the completion and the inline/summary finding counts, and the composer exposes one
review per run.
