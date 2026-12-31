# Interleaved aggregate check lifecycles

`packages/evaluation/test/interleaved-check-lifecycles.test.ts` runs two
`createAggregateCheckLifecycle` instances sharing one `@ctr/github-app` check
client against a local recording `fetch` transport. Both lifecycles use the
same head SHA and the stable `CompleteTech Review` check name, with distinct
run IDs, `external_id` values (`run:<runId>`), dashboard URLs and assigned
check IDs (`5201` and `5202`).

The transport uses a synthetic App binding and keeps only request methods,
paths and JSON bodies. It does not keep authorization headers or contact
GitHub. Existing client scheduling is left unchanged, and explicit promise
barriers interleave the writes without sleeps.

## Scenarios

1. **Interleaved multi-batch annotations and completion:** Run A queues and
   starts, then sends 107 annotations in batches of 50, 50 and 7 before
   completing with `failure`. Explicit barriers hold Run A's batches so Run B's
   `start()` PATCH runs between batches 1 and 2 and Run B's `complete()` PATCH
   (`success`) runs between batches 2 and 3. Assertions verify the exact PATCH
   ordering and compare every recorded check ID, external ID, dashboard URL,
   ordered annotation prefix and terminal conclusion against an independent
   per-run transcript.
2. **Lost accepted response isolation:** During the same interleaved sequence,
   Run A's second annotation batch (items 51–100) is accepted by the modeled
   server and the transport then throws to simulate a lost response. Run A
   rejects with `CheckRunError` (`reason: 'transport'`), moves to
   `update_uncertain`, sends no batch 3 or completion PATCH, and refuses local
   lifecycle and client retries for check `5201` with zero extra requests. Run
   B completes with `success` and reads back cleanly on the same client.

## Boundaries

This verifies client and lifecycle behavior under the controlled in-memory
transport. Live GitHub traffic, production retry policies, durable send
intents and changes to the writer contract are outside this test.
