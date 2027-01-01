---
'@ctr/evaluation': patch
---

Add internal `reportPublishedFeedbackTransitions` helper composing `scoreFeedbackPrecisionPublicationCohorts` and `reportFeedbackVerdictTransitions` to separate verdict changes on existing findings from newly published findings by current verdict, omitting reasons and actor data.
