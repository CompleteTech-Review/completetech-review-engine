# Aggregate check-run lifecycle

The aggregate check is one app-owned check run named `CompleteTech Review` (`AGGREGATE_CHECK_NAME`). `createAggregateCheckLifecycle` in `@ctr/review` drives it through `queued`, `in_progress` and `completed`. `createCheckRunClient` in `@ctr/github-app` sends the writes. This page maps issue #392's acceptance criteria to the code and tests that show them. It covers the offline part only.

## Criteria and evidence

| Criterion                                                | Code                                                                       | Offline proof                                                                                                                                                                                                                                                                                                                                                   |
| -------------------------------------------------------- | -------------------------------------------------------------------------- | --------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------- |
| queued, then in_progress, then completed with conclusion | `createAggregateCheckLifecycle` (`queue`, `start`, `complete`)             | `packages/review/test/check-run.test.ts` (fake writer); `packages/review/test/aggregate-agent-checks.test.ts` (composed run through aggregate lifecycle and specialist creation); `apps/worker/test/aggregate-check-lifecycle.test.ts` (real client, in-memory `fetch`, all four conclusions); loopback HTTP in `packages/github-app/test/check-client.test.ts` |
| Details URL points to the dashboard                      | `dashboardRunUrl`: `https://<origin>/dashboard/runs/<runId>` on each write | The lifecycle tests check `details_url` on create, in_progress and completed writes. The integration test checks it on aggregate and completed specialist creates. The client rejects a response with another URL.                                                                                                                                              |

## Rules the tests hold

- One step forward only. A skipped, repeated or concurrent step, and any step after `completed`, is refused before any request is made.
- A completed payload must carry the same run id, head SHA and stable name. Another head or name is refused with no write.
- The dashboard origin must be a bare HTTPS origin; the run id must be a safe path segment.
- Before each update the lifecycle reads the check back and verifies its id, name, head, `external_id`, status and URL. Each write response is verified the same way.
- After a failed or mismatched write, this instance stays blocked. Reconcile outside it and create a fresh lifecycle; if the check exists, pass its confirmed ID and status as `existing`.

## Not covered here

- The name. The issue text says `Multi-Agent Code Review`; the code and the publisher contract use `CompleteTech Review`. The `@ctr/github-app` README records that as superseded. Only the owner can confirm that.
- Live GitHub. All tests use synthetic keys and an in-memory or loopback transport. None shows that a real installation accepts these writes.
- Durable send intent, leases, restart reconciliation, wiring into a worker or the pipeline, and serving the dashboard page behind authorization are separate work.
- The offline [merge-group reporter](merge-group-check.md) reuses completed PR results. Runtime integration remains open.
- The lifecycle sends annotations only when a caller passes a non-empty list; no worker or merge-group caller does so yet.
- Per-agent creation is described below; subsequent lifecycle updates are separate work.

## Per-agent check creation

`createPerAgentChecks` creates queued checks through the same check-run client only when `enabled` is explicitly true. It uses completed specialist results, matching the existing offline preview; skipped, missing and failed results produce no checks. Each check has the run's head and dashboard URL and a distinct agent name and external ID. The checks have no conclusion at creation. The caller supplies trusted results and a repository-bound writer.

`packages/review/test/aggregate-agent-checks.test.ts` passes actual `runMockReview` output to `composeConsolidatedReview`, completes the aggregate lifecycle with recording writers, and then creates optional specialist checks. A completed specialist creates `CompleteTech Review / <agentId>` with `run:<runId>:agent:<agentId>`; skipped, missing and failed specialists create none. A required specialist failure remains a terminal aggregate `failure`, whether optional checks are enabled or disabled. The test also tampers with a specialist create response and verifies the response error, uncertain agent, no second create, and unchanged aggregate identity.

The creation object rejects duplicate or malformed identities before writing and permits one attempt. Before each optional create, it checks cancellation before exposing that agent as uncertain. Cancellation after a successful create preserves its confirmed snapshot and leaves the next agent unmarked; a create that rejects after dispatch or returns a mismatched response remains uncertain and needs reconciliation before a new attempt. Skipped, missing and failed agents are never sent, and the signal is also passed to the writer. This is an offline building block: durable intent, cross-process coordination, lifecycle updates and worker integration remain for maintainers, and live GitHub behavior remains untested. The aggregate check remains the merge gate.
