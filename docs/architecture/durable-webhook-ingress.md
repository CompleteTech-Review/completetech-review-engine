# Durable mapped-installation ingress

Refs #292 (`CTR-E04-F01-T03`, `CTR-REQ-020`) and #895. This is a bounded source
integration for known installations, not completion of either parent outcome.

A valid signature alone does not accept a delivery. The API validates metadata and
signed JSON/form bytes, resolves the server-configured namespace and numeric App ID
through a separate read-only routing credential, then rechecks the installation and
repository under a checked tenant transaction. Shared row locks protect suspension
and repository membership through commit. Raw bytes, SHA-256, allowlisted headers,
verification generation, parsed payload and one opaque outbox reference commit
atomically before any SQS request. A 202 requires confirmed send and committed
queued state, or an immutable matching duplicate already in that state. A send
confirmation must include a valid MessageId and matching encoded-body MD5; a
resolved SDK call alone is insufficient. Queued
means ingress transport acceptance; it never means a review completed.

Unknown, suspended, ambiguous, cross-app, bootstrap and tenantless events are not
accepted. Lifecycle/control inbox work remains under #281. No payload claim or
hook header creates a tenant or establishes app identity. Numeric app IDs and
namespace bindings are provisioned by the installation table owner/operator. A
security-invoker trigger rejects tenant runtime identity writes even with broad
DML grants. Repository external identity, location, archival state and internal
installation/organization identity likewise require operator provisioning; ordinary
nonidentity preferences remain tenant scoped. This protects future token/publishing
callers from tenant-authored repository retargets. Application credentials never own tables or bypass RLS.

## Database boundaries

Migration 0023 extends existing deliveries with exact raw retention. Historical
rows retain absent raw bytes and cannot satisfy exact duplicate matching. GUID
case spelling remains one identity across historical and new rows; ambiguous
historical case collisions refuse migration rather than inventing provenance. A stored
`delivery_guid` generated column normalizes GUIDs without changing legacy delivery
text; non-GUID legacy IDs have no normalized identity. The app/GUID unique index
supports direct equality under the actual restricted FORCE-RLS role, avoiding
history-wide filtering through a non-leakproof text normalization expression. Delivery
identity is app-qualified. Historical reconciliation keys are immutable and explicit
keys were unrestricted, so their spelling does not prove provenance. Historical rows
have no recorded creation status. For compatibility, a keyless retry uses the exact
predecessor-derived key for its tenant, app, delivery and requested status if that key
belongs to that delivery, even when its current status has changed. This convention
also applies to an explicitly supplied predecessor-form key; callers must reuse other
explicit keys. Historical explicit retries with the same tenant, app, delivery and key
are accepted regardless of current status because their creation status is unknowable.

New rows record their immutable creation status and whether their key was generated.
A keyless retry first uses that recorded choice, even if an explicit predecessor-form
key was inserted later. New keyless keys encode the full identity as a JSON array. Explicit keys may occupy
any spelling, so allocation probes the base and suffixes `:1` through `:15`, locking
each tenant/key before inspecting it. Exhaustion raises 23505; it never redirects to
an explicit row. An explicit insert that collides with a recorded keyless row is
rejected with 23505, even for the same identity; an explicit caller must choose a
different key. The selected key is retained by the reconciliation row. Deleting that
row also deletes its retry mapping: callers needing retry continuity must retain it.
The predecessor-form compatibility rule can select an explicit historical lookalike,
including with `ON CONFLICT DO UPDATE`; its provenance cannot be recovered. Conflict
handlers should update mutable fields only, since identity columns are immutable.
Transaction advisory locks serialize choices. Transactions acquiring multiple identities
in different orders can deadlock; retry the entire aborted transaction. At repeatable read
or serializable isolation, a stale snapshot can cause a uniqueness or serialization error
after a wait; retry the entire transaction. Status remains mutable. The invoker
trigger requires SELECT and INSERT on reconciliations, with tenant context set; RLS
applies to its lookups. There is no application reconciliation writer in this repository.
Downgrade refuses repeated delivery IDs across apps, changed new creation statuses,
and identities lacking their predecessor key. This conservative check can require
operator reconciliation even for explicit keys; it never rewrites immutable history.
Raw acceptance fields
and outbox identity are immutable; deletion is denied. New outbox rows have forced
RLS and restrictive tenant guards, with tenant-qualified installation/delivery FKs.

Provision two distinct runtime credentials in addition to migration credentials:

- The tenant credential uses `openTenantDatabase`, non-owner/non-superuser and no
  `BYPASSRLS`, role membership, schema creation, privileged derived access or callable
  security-definer access. Grant tenant tables' required DML only; grant no access
  to security audit or either ingress metadata projection.
- The metadata credential has SELECT only on `webhook_installation_routes` and
  `webhook_dispatch_routes`, schema USAGE, database CONNECT, and no other application
  table, column, function-definer, role-assumption, ownership or creation capability.
  The ingress metadata adapter checks that exact capability at every checkout,
  including current-database and every durable non-system schema ownership even
  when ordinary CREATE privileges have been revoked.

Metadata projections contain only app/installation/tenant routing identity and
opaque due-reference scheduling. Revoked-public security-definer trigger entry
points update them atomically; their relation names are schema-qualified and their
search path is fixed to `pg_catalog`. Neither runtime credential may invoke them.
Tenant payload reads remain behind the ADR 0010 factory, strengthened to reject
non-tenant global-store privileges within its configured schema. Triggers are not
an ingress bypass and cannot bootstrap a binding from untrusted input.

## Recovery and cancellation

HTTP dispatch and the separately runnable dispatcher share one lease protocol:
claim increments a bigint epoch, establishes an owner/expiry, and commits; send
only the versioned opaque reference; confirm using owner, epoch and unexpired lease
and commit. A stale sender cannot confirm or defer a later lease. Attempts and
capped backoff persist; there is no terminal discard count. Worker concurrency,
batch size, pool acquisition, queries and pass deadlines are bounded. Cancellation
interrupts waits and network calls but never erases committed work.

A crash after inbox commit, an ambiguous SQS response, and a crash after SQS success
before database confirmation all leave retryable work. SQS duplicates are expected:
the consumer must deduplicate the reference and its domain effects. No exactly-once
or completed-review guarantee follows from queue confirmation. Raw provider errors,
body bytes, signatures and secrets do not enter ingress diagnostics.

## Qualification and limitations

Local reference execution uses real owned PostgreSQL 16 and the supported
LocalStack host SQS implementation. Those tests establish source protocol behavior;
they do not establish AWS deployment, queue persistence across service restart or
operator alert delivery. Prior LocalStack restart testing lost queues. #895 remains
open for durable deployment and alert acceptance.

The engineering workload reference is explicitly synthetic: one API process,
loopback PostgreSQL 16 and LocalStack, two apps/two tenants, 80/20 tenant skew sharing
a sender, one request per second sustained and four offered over one second, with 90% 1 KiB, 9% 64 KiB and 1% 1 MiB
bodies. Qualification offers a fixed 10× load of ten per second sustained and a burst of 40 over one second;
every offered request must be counted, and legitimate request rejection fails the
reference acceptance. This is not measured production demand. Rate and memory
bounds must be sized against the actual run, including JSON amplification. No
configuration boolean constitutes capacity evidence. Production workload/topology
and deployment qualification remain explicit prerequisites.

Rollback disables acceptance while retaining rows. Migration downgrade refuses
retained new raw deliveries or any outbox data; a reviewed drain/export and duplicate
app-GUID compatibility check are required before schema downgrade. No automatic
retention deletion is introduced; production retention/erasure procedures require
a separate reviewed design rather than silently dropping durable work.

## Local reference operation

Enable only the synthetic owned-service reference with `INGRESS_MODE=local-reference`.
Set `INGRESS_TENANT_DATABASE_URL`, `INGRESS_METADATA_DATABASE_URL`, optional
`INGRESS_DATABASE_SCHEMA`, explicit numeric `INGRESS_REVIEW_APP_ID` and
`INGRESS_PLANNER_APP_ID`, `INGRESS_QUEUE_URL`, `INGRESS_QUEUE_REGION`, and loopback
`INGRESS_LOCAL_ENDPOINT`. There is no migration-credential fallback. App signing
secrets retain their existing app-specific configuration. Unconfigured ingress
continues to answer 503. `INGRESS_MODE=aws` refuses activation pending deployment
qualification; the accepted AWS architecture is not a claim of deployed readiness.

Run the API normally; run the built artifact `node apps/api/dist/dispatch-ingress.js` separately for
recovery without HTTP retries. Termination cancels new work and lets committed
leases expire safely. The dispatcher only sends references, never processes reviews.
The source convenience command is `pnpm --filter @ctr/api dispatch:ingress`
(using development tsx). The explicit reference limiter is 1,200 requests/minute per
app/client. Buffering has eight process slots, eight slots per shared peer and a
25 MB body limit. A finite header-only wait queue holds at most 64 requests globally
and per normalized connection peer, for at most four seconds, before the body
parser is installed. Socket/kernel receive buffers remain separate from this
application body bound. Rate limiting still precedes waiting; queue exhaustion,
wait expiry, disconnect and shutdown cannot promote an unread body. A timed-out
adapter that ignores cancellation retains its body/work allowance until its
promise settles, so socket closure cannot create unbounded unresolved work.

The local reference has one monotonic 9.5-second transport deadline spanning wait,
body read, verification and acceptance, checked again immediately before 202. SQS
has one attempt with a four-second operation budget; dispatcher and acceptance
remain bounded at six and eight seconds, respectively, within the absolute
request lifetime. The deterministic regression delays the first eight genuine
successful local SQS responses by 2.2 seconds while preserving all 1,000 offers. It
reproduces the old two-second send timeouts and resulting overload before these
local-reference settings; this is evidence for a finite latency episode, not a
production latency guarantee or a diagnosis of every earlier host failure.

Dispatch has eight bounded workers and the tenant pool remains at two connections.
The unconfigured transport keeps its original four-slot peer cap and no wait queue. These are fixed engineering
settings that must pass the reported load, not an automatic sizing recommendation.

The reference design center is 60 deliveries/minute across two apps, 30 each, with a
four-delivery fan-out inside one second. This deliberately models an active small
organization where independent pull requests and two app subscriptions overlap;
it is a design assumption chosen to exercise the ten-second acknowledgment budget,
not an observed customer rate. The fixed 10× test offers 600/minute and a 40/second
burst. No known higher expected-peak requirement is replaced by this assumption;
production demand remains unknown and its qualification stays open. The test
captures actual host CPU affinity/quota and memory scope, HTTP status/latency for
every offer, committed queued timestamps and actual SQS receipt of every reference.
Rejected legitimate offers fail qualification even if their responses are fast.

Execute:

```bash
CTR_INGRESS_INTEGRATION=1 \
CTR_SQS_TEST_ENDPOINT=http://127.0.0.1:4566 \
CTR_TEST_PG_BINDIR=/path/to/postgresql16/bin \
pnpm --filter @ctr/api test:integration
```

Use a supported local SQS service and short private runtime temporary directory.
CI runs the direct and finite-send-latency profiles on separate runners. Each
profile owns its PostgreSQL fixtures and LocalStack service. The direct job also
runs the recovery cases and the SQS contract. The unit suite runs the proxy test.
The required verification check waits for the core job and both ingress jobs.
Failure checkpoint artifacts include the profile name after the run ID and attempt.
The command above runs both profiles locally with one worker. `CTR_FIXTURE_TESTS=1`
also enables the owned restricted-role inbox and migration upgrade tests.

The declared body mix includes JSON parsing but does not qualify eight simultaneous
25 MB adversarial JSON bodies against a production memory budget. The harness
reports API/test process RSS separately from PostgreSQL and LocalStack and imposes
no CPU quota. The 25 MB transport cap is tested independently; production resource
qualification remains open.
