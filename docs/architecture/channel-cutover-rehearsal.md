# Stripe to Marketplace authority cutover rehearsal

This rehearsal exercises the effective dated authority rules from migration 0060
with a disposable PostgreSQL instance. It uses synthetic tenants and no provider
credentials. A paid tenant begins with one open Stripe interval; a second tenant
keeps its Stripe interval throughout as an unaffected control.

## Schedule

For a reviewed future instant `T`, one transaction sets the Stripe interval's
`effective_to` to `T` and inserts an authoritative Marketplace interval whose
`effective_from` is exactly `T`. The intervals are half open, so the Stripe source
is the sole authority immediately before `T`, and Marketplace is the sole authority
at and after `T`. The rehearsal queries both sides of that boundary and invokes
`current_billing_channel()` through a role with tenant scoped RLS at runtime.

The schedule key identifies the inserted row. An exact retry is read back by
tenant and key, and the rehearsal verifies that the stored boundary and single row
are unchanged. Scheduling is not an owner approval or a provider operation.

## Withdrawal and races

Before `T`, withdrawal deletes the scheduled Marketplace row first, then restores
the Stripe row to an open interval in the same transaction. The immediate unique
index `billing_channels_one_open_authoritative_idx` requires this order because
both rows cannot be open at once. The deferred authority check sees
the completed state, preserving continuous coverage and all earlier Stripe history.
The update requires `effective_to > clock_timestamp()` when it runs. After `T`,
it does not match the ended Stripe interval, so withdrawal fails without changing
authority. A missing scheduled Marketplace row also causes the transaction to
roll back. This predicate checks the update time, not the transaction commit time;
the owner must allow a suitable margin before `T` for a real withdrawal deadline.

Two simultaneous scheduling attempts for the same tenant and boundary are run
against the database authority lock. One commits; the other cannot create a second
overlapping Marketplace interval. A separate deliberately invalid transaction
inserts duplicate Marketplace rows after closing Stripe; rollback must leave Stripe
open and the Marketplace interval absent. The unaffected control tenant remains
on Stripe across these cases.

## What this proves

The test proves local database authority transitions, half open boundary behavior,
tenant scoped resolution, serialization, and transaction rollback against migration 0060. It does not cancel Stripe billing, configure Marketplace billing, select or
change a real plan, modify a subscription, or prove that either provider stopped
charging. Local authority is a routing and entitlement decision; provider billing
cessation requires separate operational steps and evidence.

The rehearsal does not choose the production cutover instant or backout deadline.
The owner must approve those points and provider side actions before a live
migration. This rehearsal does not claim that actual dual charging has been
prevented.

Run the focused test with `CTR_FIXTURE_TESTS=1 pnpm --filter @ctr/db exec vitest
run test/channel-cutover-rehearsal.test.ts --maxWorkers=1` in an environment with
the repository's Node 24 and pnpm setup.
