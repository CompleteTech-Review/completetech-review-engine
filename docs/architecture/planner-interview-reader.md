# Sealed planner interview reader

`readPlannerInterview` returns interview history for an exact tenant, repository
and planning session. The caller must establish authorization for all three
identifiers before calling it. This reader does not resolve identity, check a
permission snapshot, or authorize an HTTP request.

The reader uses one SQL statement so rounds, questions, options and accepted
answer revisions come from one PostgreSQL snapshot. It includes only sealed
rounds and orders rounds, questions, options and revisions by their stored
sequence. Engagements retain their recorded reasons. Unanswered questions stay
in the result with an empty `answers` list. Answer revisions retain their
observation ID, include only accepted observations, and are ordered by
acquisition fence. Denied, stale, invalid and
unavailable edits are not returned. Stored comment bodies, actor metadata and
permission evidence are not exposed.

The bounded result allows at most 100 rounds, 100 engagements, 300 questions,
3,000 registered options and 30,000 accepted answer revisions. If any collection
exceeds its bound, the result is `incomplete` with `result_limit_exceeded` and
does not present a truncated history as complete. A session with no interview
returns an empty complete history; a tenant, repository or session mismatch
returns `null`.

This read model does not infer approval, expose draft or receipt state, or
establish that an external permission snapshot is current. HTTP integration and
permission-snapshot enforcement remain with the authorized API owner.
