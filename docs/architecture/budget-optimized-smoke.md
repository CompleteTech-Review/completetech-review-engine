# Offline Budget optimized workflow smoke

Issue [#598](https://github.com/CompleteTech-Review/completetech-review-engine/issues/598) is the sequence source for this synthetic
Budget optimized smoke: router selection, conditional escalation, fusion call
allocation, then the resulting fused and dedicated turns. The three cases in
[`budget-optimized-smoke-v1.json`](../../fixtures/evaluation/budget-optimized-smoke-v1.json)
cover a low-risk route without escalation, funded escalation, and required work
that cannot fit after the remaining budget is consumed.

The test calls `allocateFusionCalls` with synthetic compatibility groups. Eligible
low-risk members go through the offline rubric turn projection, which validates
per-agent attribution against the pinned head. Dedicated members use a separate
stub. Protected `data-guard` and escalated protected `threat-sentinel` membership
stays dedicated. Fixture data supplies the router selection, escalation decision,
and remaining budget; the test records required work left missing and stops making
calls once the fixture budget is exhausted.

This is a sequence smoke, not a registered preset or a production budget policy.
It uses synthetic call costs and an explicit escalation decision; it does not
select real prices, infer escalation thresholds, reserve spend, call providers,
or publish results. The original Spec v1.2 §14 and the evaluation owner's corpus
smoke set are unavailable here, so exact source parity and corpus acceptance remain
open. The owner must decide the escalation trigger, quote and reservation ceiling,
and incomplete-result behavior before operational use.
