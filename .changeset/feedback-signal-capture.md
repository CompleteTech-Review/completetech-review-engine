---
'@ctr/core': minor
'@ctr/github-app': minor
'@ctr/evaluation': minor
---

Capture developer feedback signals linked to findings. Core adds a captured feedback
signal contract (resolve, reopen, suggestion_applied, thumbs_up, thumbs_down, dismiss,
false_positive, override) that always names its finding. The GitHub App maps review
thread resolution, dismissed reviews, comment reactions and applied suggestions to those
signals, and the evaluation package derives per-agent precision from them. A reopened
thread withdraws only the thread-resolution verdict, and `override` (review dismissal)
is recorded with neutral polarity and not scored, because a stale-review dismissal after
a fix cannot be told apart from a rejection. Applied-suggestion capture is dormant for
comments this system publishes: the publisher escapes backticks, so its inline comments
carry no suggestion block until the composer can emit one (tracked under #782).
