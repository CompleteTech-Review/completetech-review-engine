---
'@ctr/db': patch
'@ctr/worker': patch
---

Add an explicit local-reference SQS consumer and Temporal worker that bind each
handoff to an immutable admitted snapshot, verify the actual workflow start and
commit that confirmation before queue acknowledgement. Preserve uncertain starts
and unsupported work without claiming a passing review.

Defer references whose ingress send confirmation is still pending, retain safe
start retries across the normal visibility lease, and preserve sanitized permanent
validation failures. Require clean owned-service shutdown in joined evidence.

Converge concurrent first handoff preparations across every canonical unique key
without weakening tenant, topology, payload or receipt identity checks.
