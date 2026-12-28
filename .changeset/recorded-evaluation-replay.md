---
'@ctr/evaluation': patch
'@ctr/review': patch
---

Add internal offline replay of synthetic recorded evaluation outputs bound to a versioned configuration and corpus.
Validate required work and publication consistency before returning replay metrics.
Reject replay records with missing policy-mandated specialists or inconsistent decision outcomes.
Reject stale approvals after dissent, inconsistent specialist or tool flags, and review events that violate the publication policy.
Check finding votes, policy snapshots, nested heads and inline comment budgets during replay.
Validate lifecycle histories and use the same recorded evidence for scoring and replay checks.
Require one history per finding ID, valid publication transitions for confirmed histories and consistent failure modes.
Check the verifier’s dispute reason and initial assessment timestamp for findings with dissent.
Require explicit human review flags on both the workflow and publication summary.
Reject incomplete initial finding assessments and records outside the pinned case set during replay.
Reject stale approvals when dispute and rejection timestamps rule out a single dismissal.
Require workflow, decision and finding evaluation reasons to match the reasons derived by core and validate indexed array contents during replay.
Validate initial assessment actors, reasons and timestamps and reject inconsistent tool and specialist reasons.
Reject publication transitions in mock review histories and verify the publisher identity and reason on planned events.
Reject recorded run IDs that disagree with the tenant, repository, pull request number or head SHA.
Match verifier disputes to canonical vote summaries and check the current head of reconciled reviews.
