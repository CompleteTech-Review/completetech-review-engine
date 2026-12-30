---
'@ctr/api': patch
---

Add an internal offline `recordDismissFeedback` composition around `authorizeReviewCommand` and `CapturedFeedbackSignalSchema` to validate and pass one attributed command dismissal with its parsed reason and stable event identity to an injected sink after exact dismissal authorization and audit acknowledgement.
