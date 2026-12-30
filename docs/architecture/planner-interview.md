# Durable planner interview records

Migration 0053 extends the existing tenant-owned `planner_sessions` lifecycle.
The owner selected this mapping for #305. The migration does not import the missing
original planner specification or establish that an interview UI, worker or
object-write path is active. Session keys are unique within a tenant and repository;
each interview binds to one existing session, and each session has at most one
interview. The current session remains bound to one repository and issue.

An interview has a positive round limit and records each engaged specialist and a
nonblank reason. Round numbers are sequential and bounded by that limit. A round
records the exact body, SHA-256, GitHub comment ID and bot actor ID. Questions have
session-unique numbers, a position from one to three, an engaged specialist and
registered options. The service seals a round only after recording its complete
question and option set. After sealing, additions and all edits or deletions are
rejected. A completion record ends the interview; history is append-only.

Later round registration may include trusted steered engagement additions. Each
addition names its specialist and reason, a caller-selected steering rule, and an
answer identified by round number, question number and option key. In the same
tenant transaction that registers the next round, the store verifies that the
answer belongs to an earlier sealed round of this interview and references an
accepted observation. Existing engagements and reasons remain unchanged. Exact
registration retries are idempotent; conflicting additions, unsupported answers,
completed interviews and failed seals leave the transaction without partial
engagement or round writes. The registration service supplies the steering rule;
external rule execution and planner writes remain disabled.

The trusted registration service must verify the live comment's issue, planner App,
bot actor, exact body and its binding to the session before it seals the round.
The database cannot independently observe GitHub or prove that registration's
body represents the stated questions. A checkbox processor must compare the live
comment against that baseline and the registered options, validate the signed
edited delivery and its actor, obtain live permission, then recheck the current
binding and latest acquisition fence inside the session-locked transaction. An
observation records the actor, event timestamp, fence, permission evidence and
outcome. Accepted observations require a live write-level permission and an exact
body hash; answers reference an accepted observation and an option in the same
round. Denials, stale edits, invalid edits and unavailable permission must also be
recorded without changing answers. The checked service is trusted to attest remote
facts; RLS and table constraints alone do not perform authorization. Each
unavailable attempt is retained under its own acquisition fence; the same delivery
can be reverified, but can have at most one terminal observation. The processor
must return an existing terminal outcome on replay rather than reapply its effects.

Answers are append-only revisions, unique per question and observation. The
processor must apply all answers for an accepted edit atomically, deduplicate
replays, and select the latest accepted observation by its ordered fence rather
than wall-clock insertion time. Older events must not overwrite newer edits. Any
strict timestamp ordering based on GitHub's second-resolution `updated_at` can
reject distinct edits in the same second; a later edit is required in that case.
Completing an interview prevents subsequent accepted answers but does not prevent
recording denied or stale observations. This schema does not grant approval for a
draft or authorize any non-comment GitHub write.

All nine new tables have forced tenant RLS, update/delete protection and truncate
protection. Interview inserts require PostgreSQL `READ COMMITTED` isolation, enforced
by a database trigger. Advisory-lock waiters then see a fresh snapshot when checking
for a seal or completion. A `REPEATABLE READ` or `SERIALIZABLE` transaction is
rejected even for an otherwise valid insert; retry the complete operation in a
new read-committed transaction. Downgrade requires the actual owning login, locks every affected table,
disables forced RLS inside the migration transaction, and refuses any retained
interview record across tenants. Disable writers before downgrade. Never delete
history merely to make rollback succeed; application rollback can leave the schema
in place. Tests using a disposable local PostgreSQL instance demonstrate the
schema constraints, not deployed role grants or live GitHub behavior.
