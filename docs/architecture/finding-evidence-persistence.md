# Normalized finding and evidence persistence boundary

Status: bounded adapter prerequisite for the remaining persistence items in #951
and #947; integration remains open. This is an explicit implementation boundary,
not a recovered original specification. It derives from migrations 0005, 0011,
0013, 0014 and 0019, the existing core schemas, and the owned offline mock path.
The replacement engineering contract and retention owner dependency #986 remain
in force.

`persistNormalizedFindings` accepts explicit findings and evidence observations
inside a caller-owned checked tenant transaction. It validates the existing
tenant/run/snapshot/agent/manifest tuple, writes normalized rows, and compares the
whole persisted batch on retry. It does not provision authority or infer evidence.
`verifyNormalizedFindings` shares the same validation, authority locks and exact
whole-batch comparison, but issues no inserts and rejects absent retained rows.
Receipt replay must use this verification operation so deletion cannot silently
recreate evidence. It still requires a nonempty batch; a clean receipt must check
for zero normalized rows separately while holding its run lock. These operations
use row locks inside the caller's transaction, not a SQL read-only transaction.

Persistence writes only into an open run. While holding the run lock, a write of a
new batch is rejected with `conflict` when the run already has a
`review_execution_evidence` receipt (migration 0024) or the bound run-agent's
status (migration 0005) is anything other than `running` (`pending`, `completed`,
`failed` or `skipped`). The status and receipt are read in a separate statement
after the locks are held: the run row lock conflicts with the receipt's foreign-key
lock, and the run-agent row is share-locked, so neither can change before the
inserts commit. `conflict` is used because the binding exists but its state
disagrees with the request; `binding_mismatch` remains reserved for an absent or
mismatched tenant/run/snapshot/agent/manifest tuple or file path. Replay of an
already-retained batch is a read-only comparison and is not gated on run state, so
`verifyNormalizedFindings` (and an identical `persistNormalizedFindings` retry) still
succeed after the caller has completed the run-agent and sealed the receipt.

Each table is written with one set-based `INSERT ... SELECT FROM jsonb_to_recordset`
statement, so a maximum batch (1000 findings, or about 7.4k evidence rows within
the 1 MiB bound) issues a constant number of statements and fits the checked
transaction's default 10 s deadline and 4 s statement timeout. Every row still fires
the composite foreign keys, CHECK constraints, RLS policies and the deferred
matching-evidence trigger. Receipts are returned in caller input order.

`TenantDatabase.transaction` maps every callback error to
`TenantDatabaseError('unavailable')` after rolling back. An integrator that needs
the adapter's `NormalizedFindingStoreError` reason (`invalid_input`,
`binding_mismatch` or `conflict`) or a database error code must capture it inside
the callback (catch, record, rethrow so the transaction still aborts) and inspect
the captured error after `transaction` rejects.
The existing `openReviewExecutionStore` commits `review_execution_evidence` and
review run terminal state in one checked tenant transaction. It does not write
normalized findings, evidence, votes or run-agent rows. Its run lock and immutable
receipt already provide a suitable atomic/replay boundary once the prerequisites
below exist.

## Missing producer and authority contracts

`MockReviewResult.findings` contains `Finding` values. Neither `MockGatewayResponse`
nor `MockReviewResult` contains `EvidenceRecord` observations with observation
times. A finding's `evidenceLevel` is a classification, not enough information to
reconstruct source, execution tier, observation time or tool provenance. In
particular, reverse-mapping that label to a source does not prove that a tool ran.
The fixed mock gateway does perform an offline TypeScript AST check, while its
missing-adjacent-test observation remains model-inferred. The producer can describe
those actual mock observations explicitly; persistence must not invent external
scanner, sandbox, provider or runtime execution.

`0011` requires each finding to reference an existing composite
`(review_run_agent_id, review_run_id, agent_manifest_id, tenant_id)` binding. The
current runtime does not insert `review_run_agents`. The mock agent uses the legacy
`AgentManifestSchema`; the registry validates `AgentManifestV1Schema`. An explicit
versioned mock manifest/provisioning contract is needed. Creating a placeholder
manifest inside persistence would erase that distinction.

The checked tenant database refuses runtime roles with privileges on global
non-tenant catalog tables, including `agent_manifests`. Runtime normalization
therefore must not add a catalog join or grant to that role. A trusted catalog
capability must validate and pin the executed manifest identity before passing it
to the tenant-scoped operation, which can then validate the run-agent tuple.

The owned worker supplies no votes to the mock pipeline. The result retains vote
summaries, not raw votes or their rationale and exact-call identities. Summary
counts cannot become `finding_votes`. Zero actual votes means zero vote rows;
nonempty vote persistence needs a separate explicit provenance contract.

## Required mapping and validation

| Persisted field                                                   | Authoritative input and rule                                                                                                    |
| ----------------------------------------------------------------- | ------------------------------------------------------------------------------------------------------------------------------- |
| `findings.tenant_id`, `review_run_id`, `head_sha`                 | Checked tenant request and locked persisted run/snapshot, never result overrides.                                               |
| `review_run_agent_id`, `agent_manifest_id`                        | Trusted pinned manifest and tenant/run-bound execution record. Reject absent or conflicting bindings.                           |
| `findings.id`                                                     | Database UUID, distinct from the mock's fingerprint-shaped `Finding.id`; retain an explicit result-ID-to-row-ID mapping.        |
| Finding fingerprint/content/location                              | Validated `Finding`, preserving its fingerprint and evidence level; validate head, agent and captured file binding.             |
| `finding_evidence.tenant_id`, `finding_id`                        | Tenant authority and the newly persisted finding UUID, never producer-supplied tenant or row IDs.                               |
| `source`, `evidence_level`, `evidence_tier`, `summary`, `details` | Validated explicit `EvidenceRecord` from the actual producer; source/level must satisfy the core rule and database constraint.  |
| `observed_at`                                                     | Explicit observation timestamp supplied by the observation producer. Persistence time is not a substitute for observation time. |

Reject NUL and unpaired surrogate text before SQL, including nested JSON strings.
Enforce core title (200 UTF-16 code units) and evidence summary (trimmed nonempty,
2000 code units) bounds without truncation. `0011` additionally requires nonempty
fingerprint, body, file path and summary, limits title to 200 PostgreSQL characters,
and stores lines as positive PostgreSQL integers. There is no database maximum
for evidence summary in `0011`; the 2000 bound comes from the core schema. Keep
that distinction explicit. A batch must remain within the existing receipt size
and resource limits.

## Adapter input limits

The adapter takes `NormalizedFindingBinding` from a trusted caller with tenant,
run, run-agent, manifest ID, manifest key, head SHA and snapshot ID. The manifest
key must already have been validated against the pinned manifest by that caller;
a tenant-table query cannot prove a global catalog key. It accepts the complete
batch for that run, with one owning agent. It is not an incremental multi-agent
append API.

The adapter accepts 1–1000 findings and 1–100 observations per finding, bounded to
1 MiB of canonical plain JSON, 100,000 nodes and depth 32. It reuses the existing
bounded JSON codec without using its manifest checksum. Empty batches are rejected:
there is no normalized row to seal an empty-batch retry. A clean run should seal
its empty result through the execution receipt. Default `status` and `details`
values must be explicit, summaries must already be trimmed, and observation times
must use UTC ISO milliseconds (`YYYY-MM-DDTHH:mm:ss.sssZ`). Rejecting implicit
normalization keeps persisted evidence faithful to the accepted input.

A finding's `file` must name a non-removed snapshot entry with full string
`content`. The entry's path is its `filename` whenever that key is present, even if
null or different, and its legacy `path` only when `filename` is absent, matching
`snapshotChangedPaths`. The authority query returns only which requested paths
match, never file contents.

Finding UUIDs derive from a domain-separated hash of tenant/run/fingerprint and
producer finding ID; evidence UUIDs derive from finding UUID and observation index.
Receipts return the producer-to-persisted identity mapping. The observation array
order is part of the replay contract. PostgreSQL comparison retains microseconds,
so conflicting sub-millisecond timestamps are not silently accepted. Confidence is
compared by its exact IEEE-754 bytes (`float8send`), independent of the session's
`extra_float_digits`.
The complete retained projection is compared with the expected JSONB inside
PostgreSQL, returning only each finding UUID and a match boolean. Evidence details
must not be decoded into JavaScript numbers before comparison: PostgreSQL can
retain `0.100000000000000001`, which the Node JSON parser rounds to `0.1`. Those
distinct numeric values must produce a replay conflict.

## Atomicity, retries and compatibility

The adapter validates the complete normalized batch before any insert and locks
the existing run, snapshot and run-agent rows. Integration must write findings and
their matching evidence in the same transaction as the receipt and terminal state;
the caller must let every adapter error abort that transaction. The deferred matching-evidence
constraint must succeed at commit. Any malformed binding, evidence, text or failed
insert must roll back all new rows and run state. Do not catch a normalization
failure and return completed review execution.

Retry handling needs an explicit compatibility decision for preexisting immutable
receipts. Those receipts have no normalized rows and no explicit evidence
observations. Returning them as proof of normalized persistence is incorrect, and
backfilling invented observation timestamps or sources is incorrect. A versioned
producer/result contract must distinguish legacy receipt replay from a normalized
run. For new runs, identical replay must return the prior result without duplicate
rows; conflicts must fail rather than use unchecked `ON CONFLICT DO NOTHING`.

Lifecycle state is separate from finding status. Migrations 0013 and 0014 require
ordered lifecycle events and epochs before advancing from detected; do not claim
the pipeline's confirmed state is normalized merely because a finding was inserted.
Append-only evidence/vote and `ON DELETE RESTRICT` guards remain intact. This work
must not add a deletion or owner-bypass path. Retention/purge remains #947/#986 work.

## Integration and acceptance work

1. Extend the owned mock producer and review result contract to emit explicit
   observation records and times, preserving model-inferred coverage notes.
2. Define and provision the exact mock manifest and tenant run-agent binding through
   existing trusted capabilities; extend fixture and operator role grants only for
   necessary tenant tables. No global catalog access for the checked runtime role.
3. Call the bounded DB adapter within the existing store transaction, with an
   explicit legacy-receipt/versioning policy and caller-owned terminal receipt.
4. Test malformed and cross-tenant/run/manifest/head/file bindings, source/level
   mismatch, missing matching evidence, text bounds, conflicting replay, rollback
   after each write, concurrent replay, and non-completed outcomes.
5. Run an owned PostgreSQL suite under the real restricted runtime role and actual
   migrations, proving the composite foreign keys, deferred constraints and RLS.
   Pure mappings or mocked queries do not establish those runtime guarantees.

Unit tests exercise input validation, trusted SQL parameters, explicit model/tool
records, precise timestamps and conflicting replay through a query double. They
do not establish SQL constraints or commit/rollback behavior. Hosted PostgreSQL
execution remains required. This slice does not claim an integrated M1 persistence
path, production evidence, or completion of #951/#947.
