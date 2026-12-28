# Planning session recovery comparison

The offline `planning-session-sweep.ts` compares an attested complete inventory of
scoped sessions and their relevant comment revisions with complete processed and
queued inventories. It returns sorted recovery candidates for open sessions. A
complete empty thread has no candidates; an unavailable inventory or open thread
returns `unavailable`, never a partial result. Identical entries across pages are
collapsed. Conflicting session states, different revisions of one comment, or
different comment inventories in repeated complete observations of an open session
make the comparison unavailable and require a fresh observation.
Completed sessions are ignored. Revision matching is exact, so an edit can be a
candidate even if an older revision was processed.

Each key is a versioned JSON tuple of tenant, repository, session key, comment ID
and revision. Values are nonblank opaque strings compared exactly. The caller must
supply the same stable identifiers and canonical revision in both webhook and sweep
observations; in particular, timestamp formatting and revision semantics must be
agreed by the integration. The inputs must cover all relevant pages and the same
scope, and identify relevant comments before calling this component. Completeness is
an attestation, not something this pure comparison can verify. It does not infer
whether a missing session or deleted comment represents work, retain comment bodies,
or recover intermediate edits that no observation captured.

The focused tests demonstrate duplicate pages, edits, completed sessions, isolation
across tenants and repositories, unavailable inputs, and replay with a synthetic
shared admission set. The existing interview model already scoped session keys to
individual tenants and repositories; it did not implement this comparison. The
existing command processor checks live comment identity and actor permissions, but
has no integration with this key.

This component neither fetches GitHub pages nor schedules or enqueues work. The
integration owner must supply authoritative scoped inventories, map webhook and
sweep observations to the same identity and revision, and use a durable atomic
admission operation shared by both paths. Snapshots can race with webhooks, session
completion, edits and other sweeps; candidates are hints, not authorization or
proof of enqueue. The existing processing boundary must revalidate current session,
comment, actor and permissions before acting. No live recovery or end-to-end
idempotency is established, and the owner must select an operational cadence and
verify production behavior. The session-start delivery dependency remains open;
see [planning interview lifecycle](planning-interview-lifecycle.md) and
[planner comment runtime](planner-comment-runtime.md).
