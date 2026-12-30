# Sweep comment admission

`coordinateSweepAdmissions` accepts only the complete result from
`sweepPlanningSessions`. An unavailable or incomplete inventory produces an
unavailable result without invoking the injected admission operation. For a
complete inventory, each candidate is passed to `admitCommentRevision`, which is
also the entry point webhook processing must use. Both callers derive the same
versioned `commentRevisionKey` from tenant, repository, session, comment and
revision identifiers. Reports contain only that key and an outcome; comment
bodies are not accepted or returned.

The admission operation is the consistency boundary. In one durable atomic
transaction it must recheck that the scoped planning session is currently open,
that the candidate revision is still the current revision for the comment, and
whether the key has already been admitted. If all checks pass, it records or
queues the work exactly once and returns `queued`; an existing admission returns
`reused`. A no-longer-current revision returns `superseded`, while a closed or
unavailable session returns `unavailable`. The checks and insertion must share
one serialization point (for example, a transaction with appropriate row locks
or a conditional insert backed by equivalent constraints); separate reads
followed by a write leave a race with edits, closure and competing callers.

Both webhook and sweep callers must share the same durable operation and key
namespace. If admission commits but its acknowledgement is lost, the caller may
observe `unavailable`; retrying the same key must return `reused`, not create
another queue item. A webhook and sweep racing on one revision likewise produce
one newly queued outcome and one reused outcome. A newer edit supersedes an old
candidate, a session closed during recovery is unavailable, and tenant identity
keeps otherwise matching comments separate.

This coordinator does not provision queues, schedule sweeps, fetch GitHub data,
or change command permissions. Completeness remains an attestation from the
inventory reader. Production atomicity, durable retry behavior and current
session/comment reads depend on the store implementation; this package test uses
a shared in-memory fake and does not establish those production properties.
