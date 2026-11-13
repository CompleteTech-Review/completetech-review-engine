---
'@ctr/db': patch
'@ctr/worker': patch
---

Add an explicit local-reference SQS consumer and Temporal worker that bind each
handoff to an immutable admitted snapshot, verify the actual workflow start and
commit that confirmation before queue acknowledgement. Preserve uncertain starts
and unsupported work without claiming a passing review.
