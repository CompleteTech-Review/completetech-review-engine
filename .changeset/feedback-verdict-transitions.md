---
'@ctr/evaluation': patch
---

Add an internal offline `reportFeedbackVerdictTransitions` helper in `@ctr/evaluation` that reconciles per-agent precision count changes between two RFC 3339 as-of boundaries to sorted finding IDs by transition, reusing `scoreFeedbackPrecisionSeries` and `scoreFeedbackPrecision`.
