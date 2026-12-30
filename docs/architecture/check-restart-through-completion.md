# Aggregate check restart through completion

`apps/worker/test/check-restart-through-completion.test.ts` exercises recovery
across more than one `createAggregateCheckLifecycle` instance joined to the
production `createCheckRunClient` over an in-memory `fetch` transport. All
reconciliation decisions stay in the test fixture.

## Local command

```bash
pnpm --filter @ctr/worker exec vitest run --maxWorkers=1 test/check-restart-through-completion.test.ts
```

## What the test proves

- **Full restart-through-completion sequence:** Lifecycle instance 1 creates a
  `queued` check run (`5001`), commits the `in_progress` update remotely, and
  loses the response. It enters `update_uncertain` and refuses further
  `start()` or `complete()` calls with no additional requests. The fixture reads
  back the remote record, confirms its `id`, `CompleteTech Review` name,
  `headSha`, `run:<runId>` external ID, dashboard `detailsUrl`, `in_progress`
  status and `null` conclusion, and constructs lifecycle instance 2 with
  `existing: { id: 5001, status: 'in_progress' }`. Instance 2 commits the
  `completed` update remotely and loses its response too. It enters
  `update_uncertain` and refuses further transitions with no additional
  requests. A final readback verifies the single terminal record with the
  original dashboard URL and `action_required` conclusion. A third lifecycle
  reconstructed at `completed` refuses `queue()`, `start()` and `complete()`
  without issuing any request.
- **Exact request order and write uniqueness:** The test asserts the exact
  request sequence (`POST` token, `POST` create `queued`, `GET` preflight,
  `PATCH` `in_progress`, `GET` reconcile, `GET` preflight, `PATCH` `completed`,
  `GET` readback), exactly one create `POST`, one `in_progress` `PATCH` and one
  `completed` `PATCH`, with stable `head_sha`, `external_id` and `details_url`.
- **Conflicting remote identity:** When the remote `head_sha` or `external_id`
  diverges after the lost `in_progress` response, the fixture reconciliation
  helper returns `undefined` instead of reconstructing a lifecycle. Even if a
  caller bypasses that check and resumes with `existing: { id: 5001, status: 'in_progress' }`,
  the lifecycle's preflight `GET` rejects the mismatch, leaves the instance at
  `in_progress`, and sends no completion `PATCH`.

## Out of scope

- Changes to the public aggregate check name (`CompleteTech Review`).
- Live GitHub API writes, real installation credentials and tenant
  authorization boundaries.
- Durable send intents, leases, persistent scheduling and worker runtime
  wiring.
