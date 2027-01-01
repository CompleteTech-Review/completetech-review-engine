# Shared PR context artifact

The internal artifact contract reuses the [v1 context encoder](shared-pr-context.md).
A caller supplies the authorized run binding and byte budget, a trusted
repository adapter, and a lazy loader for the admitted capture, symbol map,
linked requirements and evidence summary. The artifact contains the encoder's
exact UTF-8 context, format version, byte count and SHA-256 digest.

The repository key is the pair of tenant ID and run ID. Snapshot, head, repository,
pull request and installation are part of the encoded binding and must match the
request on every read. A changed binding is a conflict for that key. The adapter
serializes the absent-key path, calls the loader and encoder once while a
creation is in flight, and returns the first committed artifact to all later
callers. A failure before commit permits another attempt. After a commit, a
retry reads the same artifact even if the original response was lost.

The resolver checks the stored version, byte count, digest and complete binding
before returning a frozen, detached result. A caller with a smaller budget
receives a budget error if the stored bytes exceed it. A failed read leaves the
committed artifact in place. The adapter must restrict access to the authorized
tenant and run, store only the resolver's encoder output and preserve the original
bytes. Source provenance and access authority remain the caller's responsibility.

The programmatic local mock entry point can be opted in and composed with an admitted-capture reader,
`createLocalSharedContext`, an operator-supplied `KeyService` and an explicit
expiry. The database repository stores the exact bytes in an authenticated
`@ctr/evidence` envelope with tenant, run, head, artifact ID, digest and expiry
as binding. Every use rechecks the admitted capture and its digest. The mock
stage receives the committed context's head files only after they agree with the
execution store's independently checked snapshot. No source enters workflow
history or a provider call. The ordinary mock path remains available without
this composition.

### Local worker size limit

The opt-in worker supports **4 MiB of encoded plaintext** per run. This
matches the evidence envelope and migration 0057. The budget includes the
domain prefix, escaped diff and file text, metadata, and auxiliary sections.
Snapshot admission measures the inputs separately. A valid snapshot can
therefore exceed this worker's limit.

The worker returns `budget_exceeded` before writing a context or executing a
stage. It never truncates a file or silently falls back to another mode.
Repeating the same request cannot fix a size failure. Select an approved
execution profile that can handle the snapshot or leave it unexecuted.
Treat a missing receipt as incomplete. No decision is implied.

### Access and retries

The repository refuses to return or recreate the artifact at or after its
stored expiry. It checks the deadline after sealing and opening and again
after the database transaction returns. A commit that crosses the deadline
may retain ciphertext, but the caller receives no plaintext. A later
configuration cannot extend an existing artifact's lifetime.

The worker gives context loading its own wait limit equal to the configured
mock stage timeout. A cancellation or timeout stops the wait and signals the
reader, symbol observer and artifact transaction. The worker starts no review
stage on a failed context load. The database checks cancellation before
committing. A transaction already committing can still retain its immutable
record. A read or key operation already in flight may finish during cleanup.
The reader allows one second to connect and five seconds per query. It
discards interrupted connections instead of sending another query on a busy
connection. If a client cannot be released safely, the reader preserves its
existing quarantine behavior.

Loading the context is an authorization check before execution. A rejected
or timed-out load can mean the capture is missing or its grant was revoked.
The worker propagates the failure without recording a review decision or
execution receipt. Retrying the same admitted run must recheck authority.
The [snapshot retry contract](../operations/snapshot-admission.md#execution-retries-and-retention)
applies even if the snapshot was retained during an earlier attempt.

The artifact and its context lineage are immutable, and their foreign keys pin
the linked history. Retention and any future archive-before-purge process follow
[ADR-0013](../adr/0013-history-table-retention-and-purge.md), including holds
and cross-tier foreign-key closure. Expiry alone establishes neither purge
eligibility nor authority to delete.

The current local producer marks the TypeScript-family top-level symbol map
`partial`: it examines at most 20 eligible head files, and unsupported or failed
observations do not imply an empty file. Pre-stage evidence remains `unknown`,
with no items or source digest.

The consumer (`consumeSharedPrContext`) snapshots the scalar request fields
(`tenantId`, `runId`, `expectedHeadSha`, and `budgetBytes`) once before the
first `await`, and uses that snapshot for admitted capture reads, run-binding
checks, artifact resolution, and byte-budget enforcement. Later mutations to the
caller's request object while awaiting capture admission cannot redirect binding
validation or raise the budget.

The consumer (`consumeSharedPrContext`) accepts an optional server-composed
`TrustedSharedContextRequirementsLoader` for the v1 `requirements` section. When
the loader is omitted, requirements remain `unknown` with no items, source ID, or
source digest. When supplied, the loader runs only inside first artifact
creation after admitted capture authorization and receives the frozen
`{ tenantId, runId, snapshotId, headSha }` binding and `AbortSignal`. Returned
sections must match `formatVersion: 1` and that exact binding; `complete`
sections must provide a non-empty `sourceId` (at most 256 UTF-8 bytes), a
lowercase SHA-256 `sourceDigest`, and valid `items` (at most 1000). Each item
must have exactly `id` and `text`, a unique non-empty ID (at most 256 UTF-8
bytes), and non-empty text (at most 16,384 UTF-8 bytes). Sparse arrays and
unexpected item fields are rejected. The consumer copies each validated item
before symbol observation, so later changes to the loader's objects or array
cannot alter the first artifact. The section is included in normal v1 byte
budgeting and SHA-256 hashing. Malformed,
misbound, unavailable, cancelled, or over-budget loads fail before commit and
leave the key absent rather than recording false completeness. Replay still reauthorizes the admitted capture and returns the exact committed
bytes without invoking the requirements loader again. On every readback, the
consumer also reuses the same v1 `requirements` structural and binding checks
(`formatVersion: 1`, exact `tenantId`/`runId`/`snapshotId`/`headSha` match,
`unknown` without items or provenance fields, or `complete` with exact keys,
non-empty `sourceId`, lowercase SHA-256 `sourceDigest`, and bounded unique
items). A stored artifact that fails these checks is rejected with a generic
error without invoking the loader, repairing the stored bytes, or disclosing
requirement text. These checks validate structure and binding only: they do not
independently verify source trust, authenticity, or provenance authority, which
remain the responsibility of the admitted-capture reader, repository adapter,
and server-composed requirements loader. Older immutable artifacts are not
retrofitted, and retention and the v1 codec remain unchanged.

No production planner requirements source is selected here, and normalized
evidence has no pre-stage completeness marker. Request-snapshot verification
runs offline with fake readers, loaders, and repositories; live database,
Temporal, and S3 integration remain covered only on GitHub CI. These states do
not meet the original full-content acceptance criterion; full #343 remains open
along with #789 and the existing human, security, legal, privacy and live gates.
