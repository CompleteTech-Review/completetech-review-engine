# Offline planner approval decision

`decidePlannerApproval` is an internal decision helper for a verified generated
draft. It grants an approval only when the requested `ReceiptBinding` exactly
matches the current repository, session, version and digest. Current permission
evidence must be available, belong to the same actor and repository, and pass
`isLiveWritePermission`. Read access, stale bindings, mismatched identity and
unavailable evidence are denied.

Every decision is sent to the injected audit recorder with the actor, requested
binding, a bounded permission snapshot and an approved or denied outcome. The
record contains no comment body. If audit persistence rejects, the helper returns
`unavailable` with a null approval; callers cannot use the unrecorded decision.

This gate is separate from preview authorization, which permits a comment-only
preview and does not grant plan approval. It performs no GitHub calls and does
not enable planner writes. `plannerWrites` remains disabled; a production
approval endpoint and any post-approval write workflow remain open.

The Vitest suite covers a writer, read-only issue author, stale version, changed
digest, swapped actor and repository, unavailable permission evidence, audit
failure and the bounded audit shape. These are offline decision-model checks,
not live GitHub authorization or audit-storage evidence.
