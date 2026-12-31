# Aggregate overlapping transitions

`packages/evaluation/test/aggregate-overlapping-transitions.test.ts` exercises
concurrent calls against `createAggregateCheckLifecycle` and the real
`createCheckRunClient` using a controlled in-memory `fetch` transport modeled on
`aggregate-start-recovery.test.ts` and synthetic credentials only. It keeps the
current `CompleteTech Review` check name (`AGGREGATE_CHECK_NAME`).

## Local command

```bash
pnpm --filter @ctr/evaluation exec vitest run --maxWorkers=1 test/aggregate-overlapping-transitions.test.ts
```

## What the test proves

- **Queued create held:** Competing `queue()`, `start()` and `complete()` calls
  fail immediately with `a check run step is in flight` without issuing a second
  create `POST`, a readback `GET` or any `PATCH`. After release, the lifecycle
  completes once with the same check run ID (`5001`), `headSha`, dashboard
  `detailsUrl` and `success` conclusion.
- **Start readback held:** Competing `queue()`, `start()` and `complete()` calls
  fail immediately while the pre-start `GET` is deferred, so the check cannot
  finish early or send duplicate `PATCH` requests. After release, the winning
  transition moves to `in_progress` and completes once with the same identity.
- **Final annotation append held:** With 51 annotations delivered in two batches
  (50 and 1), competing `start()` and `complete()` calls (with or without
  annotations) fail immediately while the final batch `PATCH` is deferred. No
  duplicate annotation batch or early terminal `PATCH` is sent. After release,
  every annotation is accepted exactly once and one terminal `completed` `PATCH`
  finishes the run.
- **Failed preflight read:** A transient `503` on the pre-start `GET` rejects
  before any mutating request, leaves the lifecycle `queued` and permits a fresh
  `start()` and `complete()` on the same instance.
- **Ambiguous terminal write:** A transport drop after the server accepts the
  terminal `PATCH` moves the lifecycle to `update_uncertain`, refuses further
  `start()` and `complete()` calls with zero extra requests, and requires
  external readback via `client.get(5001)`. A fresh lifecycle resumed with
  `existing: { id, status }` refuses duplicate completion.

## Local serialization vs. cross-process recovery

- **Local serialization** is the in-memory `busy` guard inside a single
  `createAggregateCheckLifecycle` instance. It prevents overlapping calls on
  that instance from issuing duplicate creates, finishing early during a
  preflight read or duplicating annotation batches. It is strictly single
  instance and single process; the client's write queue is also process-local.
- **Failed preflight vs. ambiguous write:** Because a preflight `GET` runs
  before any mutation, a failed read leaves the confirmed status intact and
  allows another attempt. A failed or dropped write (`POST` or `PATCH`,
  including annotation appends and terminal updates) may have been accepted by
  GitHub, so the instance transitions to `create_uncertain` or
  `update_uncertain` and stops sending writes.
- **Cross-process recovery** is not provided by the lifecycle object. Separate
  worker processes, restarts or distinct lifecycle instances constructed for the
  same run do not share the `busy` flag or uncertain state. Cross-process safety
  requires durable send intent, leases/fencing, external reconciliation of the
  remote check run and accepted annotations, and resuming a fresh lifecycle with
  the confirmed `existing: { id, status }`.

## Out of scope

- Live GitHub API behavior, real installation tokens and owner confirmation of
  the public check name (`CompleteTech Review` vs. `Multi-Agent Code Review`).
- Worker persistence, durable send intents, leases and automated reconciliation.
- Full CI or multi-worker test runs (executed on GitHub).
