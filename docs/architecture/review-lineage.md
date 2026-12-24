# Review lineage records

Migration 0054 adds durable metadata under the replacement engineering contract
for #302. A context snapshot identifies a caller-computed SHA-256 content digest
(lowercase 64-digit hex) and an optional parent from the same tenant, review run
and head. The database checks digest syntax and lineage, not the bytes or the
truth of the caller's assertion. The parent must already exist, and snapshots
are immutable, so the parent chain cannot be changed into a cycle.

A tool execution names a terminal result, its context, and optionally an existing
artifact from the same tenant, run and head. The evidence-artifact lifecycle and
its ciphertext/plaintext digests remain in the existing table. An invocation's
one-to-one lineage record pins a context, a lowercase SHA-256 endpoint fingerprint
and a nonblank template version. The fingerprint is caller supplied; this schema
does not validate endpoint identity, normalize URLs, or authorize providers. The
existing invocation stores token, cache and cost usage and its ledger event; the
existing `finding_votes` record links each finding-specific vote to an invocation
in the same run and tenant. Votes are not publication decisions. Existing rows
remain valid and have no fabricated provenance; writers must explicitly insert
these records. No production execution or evidence capture integration is implied.

All three new records are tenant-isolated and immutable. A caller supplies stable
IDs and compares all retained fields on a uniqueness conflict before treating a
retry as equivalent; the database does not perform this comparison. Rollback is
for disposable schemas only and refuses to discard retained lineage from any tenant.
This is a bounded schema contract, not an import of the unavailable original
specification or evidence of an end-to-end review; #236 remains open.

A retained context also binds the run's repository, pull request and commit snapshot.
The insert copies those identities and the GitHub PR number from the visible run,
PR and commit snapshot, or checks caller-supplied identities as assertions. Composite
foreign keys prevent later reassignment or PR renumbering, including concurrent
changes, while run status and PR metadata remain mutable. When a verified commit
capture exists, its immutable `pullNumber` must match the PR number at attachment.
A legacy unverified capture supplies no such independent proof: without a caller
assertion the record pins the number visible at attachment and cannot detect an
earlier change. This is not a fresh GitHub lookup or proof of live provider state.

Invocation insertion already emits an append-only usage event and accepts only
terminal `completed` or `failed` statuses. Migration 0054 therefore rejects changes
to invocation accounting and provenance fields for all invocations, including
legacy unlinked rows; a no-op update is allowed. The legacy run reference retains
its prior behavior until a lineage record binds it. On attachment the database
requires an existing event whose tenant, reservation, run, units, cost, provider,
model and token details match the invocation, and a reservation explicitly bound
to the same run. Missing, unassigned or another-run reservations and inconsistent
legacy accounting fail closed. The reservation and run links remain protected
by foreign keys. This check cannot authenticate legacy fields absent from the
ledger event, such as status, currency, request ID, agent and timestamp; it retains
their values from attachment onward without claiming their earlier history.
