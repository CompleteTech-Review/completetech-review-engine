# Idempotency keys

State-changing writes that have a review run and a source commit derive their
idempotency key with `deriveIdempotencyKey` from `@ctr/core`. The same logical write must
produce the same key on every retry.

The library applies to writes with `runId` and `sourceSha`. Tenant setup, plan changes,
and some ledger writes do not have those inputs; they need an extended key shape or a
table-specific idempotency column rather than this API.

## Inputs

| Field        | Meaning                                                                                                                                                                                                    |
| ------------ | ---------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------- |
| `tenantId`   | Tenant that owns the write.                                                                                                                                                                                |
| `runId`      | Review run the write belongs to.                                                                                                                                                                           |
| `deliveryId` | Stable identifier of **one logical write/row**, not one provider event. A single webhook delivery can produce review, check-run and status rows; namespace or derive a distinct `deliveryId` per row kind. |
| `sourceSha`  | The reviewed commit SHA (40 lowercase hex characters).                                                                                                                                                     |

Identifiers are used verbatim: they are not trimmed or Unicode-normalized, and each is
limited to 200 UTF-16 code units. Any namespaced delivery ID must also stay within that
bound. The canonical preimage is:

```text
JSON.stringify([version, tenantId, runId, deliveryId, sourceSha])
```

The key is `ctr:1:<sha256>`. It is an identifier, not a secret: never put credentials or
customer content in any input.

## Usage

- **Orchestrator** — key each workflow transition. Use the webhook delivery ID when one
  delivery maps to one transition; if it fans out, derive a stable namespaced ID such as
  `<deliveryId>:transition:<name>`.
- **Publisher** — key review, check-run and status rows separately. Reuse the same
  `deliveryId` on retries to recover the existing write for that kind; do not reuse
  one provider delivery ID across kinds, because `github_publications` enforces
  `UNIQUE (tenant_id, idempotency_key)` across all kinds.
- **Ledger** — key reservations, settlements and refunds. A refund is a new logical write
  with its own `deliveryId`; a retry of the same settlement reuses its key. Tables that do
  not have an idempotency-key column (for example `usage_settlements`) need an explicit
  key column before they can adopt this library.

## Consolidated review publication

The consolidated summary already contains `reviewKey`, derived as `run:<runId>`;
the publication schema verifies that it matches the run. The local
[`MockReviewPublisher` test](../../packages/review/test/mock-review-publisher.test.ts)
publishes twice and verifies one updated local record. This single-writer mock is not
a GitHub publisher or a concurrency-safe production receipt store. The
[review worker](review-worker.md) does not publish GitHub reviews.

The live publisher runtime (#403) must implement the GitHub writer and consume and
persist the summary's `reviewKey` and the corresponding GitHub review ID. Coordinate
that run-level identity with the distinct per-write `ctr:1` keys in #402. An exact
retry reuses its write key: reconcile a pending or uncertain outcome with GitHub, and
once completed re-read and return its existing receipt without another GitHub write.
If absence is established, the same logical write may be retried subject to the head
and authorization checks. A deliberate body update is a new logical write with its own
stable write key, targeting the same GitHub review ID; retries of that update reuse its
key. An unresolved outcome must not trigger a blind write.

Live publisher regression tests must separately establish that an exact replay causes
no additional GitHub write and that a deliberate body update leaves one updated review.
They must also cover concurrent attempts and failure after GitHub accepts a write. The
mock's changed-body second publish only demonstrates a local upsert; it does not model
per-write receipts, reconciliation, or the live acceptance criteria.

### Pure retry planner input authority

`packages/review/src/review-retry-plan.ts` is an internal pure decision step. Its caller
supplies the recorded `reviewKey`, the persisted per-write idempotency key, classified
receipt or reconciliation observation, intended head, current head, current permission
result, injected time and Retry-After deadline. The planner binds every observation and
receipt to the supplied review and write keys. It returns a completed receipt unchanged,
requests reconciliation for pending state, and converts confirmed remote acceptance into
a receipt retaining the remote review ID. Unknown outcomes defer. Confirmed absence can
dispatch with the same key only once the deadline has elapsed and the head and permission
still match. A deliberate body update supplies a distinct write key and an existing
review ID; it cannot create a replacement review.

These inputs are trusted facts only to the extent the caller obtained them from the
durable write record, authoritative GitHub reconciliation and current authorization
check. The planner does not fetch or verify those facts, persist a receipt, reserve a
key, serialize concurrent attempts, schedule a retry, sanitize a body or perform a
GitHub write. The pure tests establish its decision table with synthetic receipts and a
fake clock; they do not prove live GitHub uniqueness or the correctness of the caller's
observations. The integrated publisher still owns those controls and fault tests.
The [sequential body revision replay](retry-sequential-body-revisions.md) records a
focused local transcript with two deliberate edits, per-write receipt binding, deadline
retry and authority withdrawal.

## Pending and completed writes

Persist the key **with a pending state** before performing the side effect, then mark the
row completed after the effect succeeds. A duplicate key means:

- if the existing row is `pending`, reconcile it (the side effect may or may not have
  happened); do not blindly skip it;
- if the existing row is `completed`, treat the retry as done and re-read the row.

An outbox or equivalent reconciliation job should close abandoned `pending` rows.
`github_publications.state` already models pending/published/updated/failed.

## Publication retry coverage and remaining integration

The schema's unique key prevents duplicate local publication rows, not duplicate
GitHub reviews. The mock review publisher overwrites a single local record on a
sequential retry; it is not a concurrent receipt store or a GitHub writer. The
check-run client pauses its in-process installation queue on a numeric Retry-After
and returns the error without replaying the request. Its queue test exercises an
explicit retry after a rejected create for HTTP 403 and 429, with the same body,
and verifies that the second dispatch waits for the deadline. This does not prove
that an ambiguous request was rejected or that a GitHub review is unique.

The integrated review publisher still needs durable per-write intent, concurrency
control and authoritative reconciliation of uncertain outcomes before retrying,
including rechecking the head and authorization. A process-local queue cannot
coordinate rate limits across processes or preserve a pause after restart. The
integrated service must exercise the timeout scenario in the review specification;
live GitHub behavior and service-backed database checks remain to be verified in
their respective environments.

This pending → completed pattern applies to tables with mutable state. Append-only
tables such as `finding_votes` and `usage_events` cannot transition from pending to
completed; write an outbox or reconciliation row and insert the immutable event once.

Uniqueness is table-specific: `github_publications` uses
`UNIQUE (tenant_id, idempotency_key)`, while `finding_votes` uses
`UNIQUE (tenant_id, finding_id, idempotency_key)`.

## Versioning and reading stored keys

`IdempotencyKeySchema` validates only the current version emitted by
`deriveIdempotencyKey`. `PersistedIdempotencyKeySchema` accepts any positive version up
to nine digits; `parseIdempotencyKey` validates a stored key and returns its version and
digest. Use those readers for persisted keys.

The prefix is part of the persisted key. A derivation change requires a coordinated
migration and must not silently rewrite existing keys.

## Webhook deduplication and processing keys

<!-- ctr-key: CTR-E04-F02-T01 -->

A redelivered GitHub event must never cause a second review. Two layers enforce that.

### Delivery ID

`webhook_deliveries` accepts each `X-GitHub-Delivery` once per app:
`UNIQUE (app_slug, delivery_id)`, plus `UNIQUE (app_slug, delivery_guid)` on the
case-normalized GUID so a redelivery spelled with different letter case also collides
(migration 0023). `webhook_outbox` holds at most one row per delivery
(`UNIQUE (delivery_id)`), and a verified delivery is bound by foreign key to the
installation that sent it (`webhook_deliveries_installation_fk`).

### Processing keys

A delivery ID only deduplicates one transport event. The same work can also arrive
under different delivery IDs (for example, a manual re-request or the open-PR sweep
enqueuing a head SHA that a webhook already admitted), so the unit of work has its own
processing key. Each processing identity is bound to one installation together with the
head SHA (review) or the session (planner):

| Work       | Processing key                                                                                                | Installation binding                                                                                                                                                                                 |
| ---------- | ------------------------------------------------------------------------------------------------------------- | ---------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------- |
| Review run | `db:review:<tenant>:<pull_request>:<commit_snapshot>:<head_sha>`                                              | The commit snapshot records `capture_installation_id` under `commit_snapshots_capture_installation_fk` and is immutable (0028). Admission rejects a snapshot captured by another installation.       |
| Planner    | planner session `(tenant, repository, issue)`, then attempts keyed `(tenant, session, comment, command_hash)` | `planner_sessions.installation_id` and `github_installation_id` are frozen by `preserve_planner_session()`. The planner store rejects a session whose installation differs from the current binding. |

The review key is derived in the database by `assign_idempotency_key()` (0019) and
enforced by `UNIQUE (tenant_id, idempotency_key)`. `reviewRunProcessingKey()` in
`@ctr/db` composes the same string; the snapshot store reads the run back with it, and
`packages/db/test/processing-keys.test.ts` checks it against the committed catalog
baseline so the two cannot drift.

**Decision: installation is bound through the snapshot, not spelled into the key.**
The snapshot ID determines one (installation, pull request, head SHA) capture, so adding
the installation to the string would add no uniqueness. Rewriting the key would also
split existing runs: persisted keys are immutable, and a retry of a run created under
the old format would derive a new key and insert a second run. A different installation
reaching the same head SHA gets a `conflict`, not a second run. If a future change ever
needs one run per installation for the same head SHA, it needs a versioned key and a
migration that keeps old and new formats mutually exclusive per snapshot.
