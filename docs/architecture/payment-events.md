# Payment events and reconciliation

This slice supplies verified Stripe webhook projection, immutable replay checks and a
read-only subscription comparison library. It does not yet provide a working payment
ingestion service under the current restricted PostgreSQL policy, a scheduled
reconciliation job, or billing effects. Issues #846 and #703 remain open.

## Webhook route

- `POST /webhooks/stripe` exists only when `BILLING_MODE=stripe`; other modes return 404.
- `STRIPE_WEBHOOK_SECRET` is the current endpoint signing secret, and
  `STRIPE_WEBHOOK_SECRET_PREVIOUS` is accepted during rotation. Both are redacted from
  configuration views, and `stripe-signature` is redacted from logs.
- The signed payload is `<t>.<raw body>`, hashed with HMAC-SHA256. Every configured key is
  compared against every `v1` value with `timingSafeEqual`. Other schemes are ignored.
  Missing, repeated or malformed timestamps, no `v1`, more than eight signatures, and
  headers over 4 KiB are refused.
- Timestamps must fall within 300 seconds of the server clock in either direction.
  Invalid clock or tolerance configuration fails closed.
- Responses: 400 `invalid_signature` for verification failures; 400 `invalid_event` for
  malformed verified envelopes; 415 for a non-JSON content type; 413 over 256 KiB; 503
  when signing or persistence is unavailable or persistence reports a conflicting claim;
  200 `{ received, duplicate }` for a newly recorded event or an identical replay
  whose retained status is `processed` or `ignored`.
- Matching an event that is still `received`, is `processing` or has `failed`
  yields the same generic 503. A missing or unknown replay status also fails
  closed. The response never exposes the row ID or status. This check does
  not reopen a failed event or change the current persistence restrictions.

## Stored projection and replay identity

`payment_provider_events.payload` holds an allowlisted projection, never the raw body:
event id, type, non-negative `created`, `livemode`, `api_version`, and the object's id,
kind, customer id, subscription id, status and amount. Emails, names and addresses are
dropped. Amounts are safe non-negative integer minor units with an upper-case currency.

A webhook body follows the endpoint's configured API version, which the event reports
as `api_version`; the `Stripe-Version` the reconciliation client sends does not change
it. `api_version` is recorded as delivered (a string of at most 32 characters, otherwise
`null`) and is not validated, because refusing an unrecognized version would drop
verified events. Stripe's `2025-03-31.basil` changelog moved an invoice's subscription
from the top-level `subscription` field to `parent.subscription_details.subscription`;
other objects, such as checkout sessions, still use the top-level field. The projected
subscription id therefore uses this precedence:

1. If `parent.subscription_details.subscription` is present and not null, it alone
   decides: an id string or expanded object's `id` is kept, and a malformed value
   projects as `null` without falling back to a possibly contradicting legacy field.
2. Otherwise the top-level `subscription` field is used, with the same id rules.

The same subscription id projects identically from either shape. This code has not been
checked against live Stripe deliveries; the shapes come from Stripe's published
changelog and are covered only by synthetic tests.

**Any change to this projection is a breaking change for deduplication.** Stored payloads
are immutable under 0048 and a replay matches only when the projected payload is equal,
so a provider retry of an already stored event whose projection changed is a `conflict`
and the route answers 503 indefinitely. A projection change needs a reviewed migration
plan for already stored events (for example a versioned projection) before it ships.
The checked store cannot currently persist any row (see below), so this route has not
stored events under an earlier projection through it.

`createPaymentEventStore` inserts with `ON CONFLICT DO NOTHING`. A duplicate key is a
replay only when the complete immutable claim agrees: event type, tenant, billing account
and minimized payload for events; object type/id, tenant, account, outcome and details for
reconciliation records. JSON object key order is insignificant; array order and values
are significant. Any changed claim is a fixed `conflict` error, never silent success.
Invalid or unserializable JSON and driver errors do not expose their original messages.
JSON projections are limited to 256 KiB. The store exposes no update or delete method.

This contract binds the minimized projection, not discarded raw provider fields. A new
reconciliation snapshot needs a new run id when processor state or local claims change.
Retrying the same run after observing changed state fails with a conflict; callers must
not label that changed observation as a successful replay.

## Retained state and rollback

Migration 0070 requires new events to enter as `received` with zero attempts.
The database sets `received_at` to the start of the insert statement, even
when a caller supplies a different time. Applying this migration preserves
all existing rows. To roll it back, stop ingestion and run the 0070 inverse
as the migration owner. This removes only the initial-state guard.

Migration 0048 retains each provider event identity, attribution, minimized payload and
receipt time. DELETE and TRUNCATE are refused, preserving provider event deduplication
keys. Attempts cannot decrease. `received` may move to `processing`, `ignored` or
`failed`; `processing` may move to `processed`, `ignored` or `failed`. Terminal records
are immutable. `failed` does not reopen: corrective processing needs a separately
reviewed, independently recorded effect workflow. This migration supplies no such workflow.
Reconciliation records reject UPDATE, DELETE and TRUNCATE. The stuck-event index covers
only `received` and `processing`; no scheduler or repair worker is implied.
Both guard functions run with `search_path = pg_catalog`, so caller search paths cannot
redirect the built-ins they use.

No historical row is rewritten and no accepted tenant policy is relaxed. Retention also
refuses parent deletion cascades that would erase these rows; tenant offboarding/erasure
requires the separate policy under #986. The 0048 inverse runs as a single statement under the
migration owner, locks both tables, checks all tenants including quarantined NULL rows, and refuses
to remove the guards while any record remains. Only empty-table rollback is supported.
The owner temporarily disables FORCE within that transaction for the all-tenant check;
a refusal rolls the entire transaction back, including the FORCE change. There is no
application purge capability or privileged service-role exception.

## Database credential boundary

The former ADR 0007 ingestion-bypass proposal was superseded by accepted
[ADR 0010](../adr/0010-enforced-tenant-database-sessions.md). Current forced RLS and the
restrictive tenant guard quarantine NULL-tenant payment rows. A superuser, owner or
`BYPASSRLS` credential is not an acceptable workaround.

`openPaymentEventStore` clears session state and checks the dedicated credential on each
checkout. It rejects privileged roles, role memberships, database/schema ownership or
creation, missing SELECT/INSERT grants on either payment table, UPDATE/DELETE/TRUNCATE/
REFERENCES/TRIGGER grants, access to other application relations, executable application
security-definer functions and absent forced RLS. It discards failed connections and uses
fixed error messages. `PAYMENT_EVENTS_DATABASE_URL` must not be a migration credential.

These checks do not create a NULL-tenant access policy or a tenant session. The store
runs `DISCARD ALL` on every checkout and never sets `app.tenant_id`, so forced tenant RLS
refuses every statement with 42501: the checked store currently cannot persist ANY row,
attributed or unattributed, in either payment table. Every write is reported as the
fixed `unavailable` error and writes nothing; the webhook route answers 503 and every
reconciliation write is counted as `sinkFailed.unavailable`. The real PostgreSQL suite
pins this for attributed events and reconciliation records as well as unattributed ones.
A reviewed tenant-scoped transaction path or ingestion capability, with real PostgreSQL
acceptance tests, is required before enabling this route operationally; this slice adds
no privileged path. `createPaymentEventStore` is a
low-level injected-query library; it does not validate a caller-supplied connection's
privileges. It is used with an owned fixture administrator only to test row semantics.

## Provider and channel names

Migration 0004 names the Marketplace billing channel `marketplace`; migration 0006 names
its provider `github_marketplace`. `paymentProviderForChannel` and
`billingChannelForProvider` implement the mapping. `disabled` has no provider.

## Reconciliation library

`reconcileStripeSubscriptions` takes local subscriptions, an injected processor client
and a sink. It validates all local claims before any lookup or write. For each processor
subscription id it writes one record keyed `stripe:subscription:<sub id>:<run id>`:

At function entry it captures the validated run id, subscriptions, processor client, sink
and optional abort signal. Those captured inputs define the entire invocation: replacing
fields on a reused options object while a lookup or write is pending cannot change keys,
record details, attribution, later dependencies or cancellation. Client methods are called
with their original receiver. A retry is a new invocation and replays only when its
original inputs produce records identical to those already stored.

- `matched` when status and quantity agree. `unpaid` maps to `past_due`, `canceled` to
  `cancelled`, and `incomplete_expired` to `expired`. Local `pending_change` matches
  processor `active`. Known `incomplete` and `paused` statuses always mismatch.
- `mismatched` records differing fields; `missing` means a processor `resource_missing` 404.
- `duplicate` means multiple local claims for one processor id. It is unattributed,
  records a count and an order-independent digest of all claim identities and values,
  and skips the processor lookup. Changed claims with the same count conflict on replay.
  Being unattributed, it can never be written through a tenant-scoped credential.
- Processor errors and malformed custom-client responses write nothing and count as
  `failed`. Identical persisted outcomes count as `replayed`.
- A sink failure is counted for that subscription in `sinkFailed` by reason (`conflict`,
  `invalid`, `unsafe_role`, `unavailable`; any non-store error counts as `unavailable`)
  and the run continues with the remaining subscriptions. Only an abort or invalid
  input stops a run.

The summary is `{ matched, mismatched, missing, duplicate, failed, replayed, sinkFailed:
{ conflict, invalid, unsafe_role, unavailable } }`; each processor subscription id is
counted exactly once. A retried run converges only when nothing changed: identical
outcomes are `replayed`, while a changed observation under the same run id is reported
as `sinkFailed.conflict`, never as a replay, and needs a new run id to be recorded.

`createStripeSubscriptionClient` uses only the injected `fetch` for a read-only GET.
It pins `Stripe-Version: 2025-03-31.basil` (`STRIPE_API_VERSION`) so the parsed shape
does not follow the account default. It requires an HTTPS origin, refuses redirects,
applies a ten-second abort signal and a 256 KiB streamed response limit, and sanitizes
transport and JSON errors. Only a 404 whose body is Stripe's
`{ "error": { "code": "resource_missing" } }` is `missing`; any other 404 (an empty or
non-JSON body, another error code, or an oversized body) is a processor failure. Responses must
match the requested id and a known status. Items must be a non-empty complete list with
`has_more: false`; each quantity and their sum must be safe non-negative integers.
Missing quantities, pagination and overflow are failures, never an inferred zero.

## Evidence and remaining acceptance

Unit tests use synthetic signatures, in-memory persistence and injected HTTP responses.
They establish library behavior only. The PostgreSQL suite uses an owned disposable
cluster, never a caller's `DATABASE_URL`, and separately checks administrator row
semantics, restricted-role rejection and the current NULL-tenant quarantine. A skipped
suite or unavailable PostgreSQL binaries is not runtime evidence.

Remaining work includes the reviewed ingestion policy, final-head real PostgreSQL guard
and catalog qualification, tenant/customer attribution, a local processor subscription-id
mapping and reader, scheduling, event processing, entitlements and actual billing effects.
Read-only drift reports do not reconcile or repair billing state. Synthetic replays do
not prove that every billing event charges once, and no live processor or processor
sandbox has been called. Issue #703 additionally requires processor-sandbox CI evidence;
that cannot be claimed from this offline slice.

The API opens the payment store in the schema named by `AUTHORIZATION_DATABASE_SCHEMA`
(default `public`); payment tables live in the same application schema as the
authorization tables. A credential the store refuses (privileged, member of other roles,
owner, or with access beyond the payment tables) surfaces as `unsafe_role`, distinct from
`unavailable`, which covers driver and database failures including the current
row-level-security refusal.
