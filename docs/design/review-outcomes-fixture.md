# Review outcomes fixture

`ReviewOutcomes` is a standalone panel for a future live PR review view. Its default
example is fictional; callers can supply preclassified findings, a review-unit
quote, a currency and monetary estimates and actuals in integer micros (one
million micros per currency unit). The panel shows six decimal places consistently.
A null actual means unavailable; zero is a valid actual cost. The caller supplies
unique finding IDs and nonnegative safe integer amounts.

Blocking decisions come from the caller, including for informational findings.
Within each decision group, findings use the shared severity rank and preserve
input order for ties. The panel does not calculate billing or policy, read live
reviews, or mutate findings. `/dashboard-preview/review` mounts `ReviewOutcomes`
with synthetic data (`actualMicros: null`), while integrating it into an
authorized live review view and obtaining real quote and cost data remain future
work.
