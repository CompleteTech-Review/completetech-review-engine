# Offline planning sweep inventory

For #657 (`CTR-E19-F01-T03`), the existing [planning session sweep](planning-session-sweep.md)
already finds missed revisions and filters exact queued and processed keys from
complete observations. `readPlanningSweepInventory(source, scope, options)` now
checks that every supplied page chain ends before it calls that comparison.

## Page contract

The caller must authorize the tenant and repository and provide local, read-only
callbacks for that scope. The reader starts each stream at `after: null`. Each
response must echo the requested tenant ID, repository ID, stream, position
(`after`) and, for comments, session key. It must include an `items` array and
an explicit `next`. Only `next: null` ends a stream. A nonblank continuation
must be new within that traversal, even on an empty page.

| Callback        | Stream      | Required observations                                     |
| --------------- | ----------- | --------------------------------------------------------- |
| `readSessions`  | `sessions`  | All authorized sessions with `open` or `completed` status |
| `readComments`  | `comments`  | Relevant current comment revisions for one open session   |
| `readQueued`    | `queued`    | Queued revisions in the repository                        |
| `readProcessed` | `processed` | Processed revisions in the repository                     |

Each record carries `tenantId`, `repositoryId` and `sessionKey`. Revision records
also carry `commentId` and `revision`. The reader checks scope and copies those
fields before requesting another page. It preserves nonblank strings exactly,
including whitespace. Each repeated open session gets a fresh thread traversal
so the pure sweep can detect disagreements. Completed sessions require no
comment reads. Both known-revision streams must finish even for an empty list.

One run allows up to 1,000 pages and 10,000 records across all streams, including
empty pages and duplicates. Callers can lower either limit with positive integer
`maxPages` and `maxItems` options. A missing or malformed page, scope mismatch,
callback failure, repeated position, exceeded limit, cancellation or inconsistent
inventory returns only `{ status: 'unavailable' }`. An optional `signal` lets the
reader stop waiting for a pending callback. The callback controls its own cleanup.

## Recovery boundary

The [offline tests](../../packages/planner/test/planning-sweep-inventory.test.ts)
compare candidate keys with `commentRevisionKey` and replay an edit as queued
webhook work. This verifies the supplied page chains and exact revision matching.
A source can still omit records or report an early end. The integration owner
must ensure visibility, consistent snapshots and common revision semantics.

The reader has no scheduler, GitHub transport, queue admission or posting path.
Production recovery still needs owner approval, shared durable atomic admission
with webhooks and current authorization checks in normal processing. See the
[planner comment runtime](planner-comment-runtime.md) and [ADR 0005](../adr/0005-tech-writer-delivery.md).
Reverting the reader leaves the existing pure comparison and stored data unchanged.
