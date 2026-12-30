# Aggregate start recovery

`packages/evaluation/test/aggregate-start-recovery.test.ts` covers an ambiguous
`queued` to `in_progress` transition through `createAggregateCheckLifecycle` and
`createCheckRunClient` using the in-memory `fetch` transport pattern from
`annotation-client-roundtrip.test.ts`.

## Local command

```bash
pnpm --filter @ctr/evaluation exec vitest run --maxWorkers=1 test/aggregate-start-recovery.test.ts
```

## What the test proves

- When the controlled transport accepts the `PATCH` moving the check run from
  `queued` to `in_progress` and drops the response, the original lifecycle moves
  to `update_uncertain` and refuses repeated `start()` or `complete()` calls
  without issuing another request.
- A simulated restart reads back the known check run (`5001`) and confirms its
  `id`, `CompleteTech Review` name, `headSha`, `run:<runId>` external ID,
  dashboard `detailsUrl`, `in_progress` status and `null` conclusion.
- A fresh lifecycle resumed with `existing: { id, status: 'in_progress' }`
  completes the check run once and refuses another `complete()` call. Transport
  counts confirm one token request, one create `POST`, one start `PATCH`, one
  terminal `PATCH` and three `GET` readbacks (pre-start, restart readback and
  pre-completion).
- If the remote `head_sha` or `external_id` changes before completion, the
  resumed lifecycle's preflight `GET` rejects the mismatch, stays `in_progress`
  and sends no terminal `PATCH`, with no duplicate create or start.

## Out of scope

- Worker persistence, durable send intents, leases and automated reconciliation.
- Live GitHub API behavior, real installation tokens and owner confirmation of
  the public check name.
- Annotation batching and annotation retry behavior.
