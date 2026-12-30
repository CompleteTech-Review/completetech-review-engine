# Optional per-agent check client replay

`apps/worker/test/optional-check-client.test.ts` joins `createPerAgentChecks` from
`@ctr/review` to the real repository-bound `createCheckRunClient` from `@ctr/github-app`
using the local in-memory `fetch` fixture pattern from
`apps/worker/test/aggregate-check-lifecycle.test.ts`. It generates an ephemeral RSA test
key in a temporary directory and uses synthetic identifiers and URLs.

## Offline coverage

- **Default and disabled configurations**: leaving `enabled` unset or setting
  `enabled: false` returns no created records and sends zero transport requests
  (neither installation token minting nor check creation).
- **Enabled creation filtering**: with `enabled: true`, only `completed` specialists
  produce `POST /repos/owner/repo/check-runs` requests with `status: 'queued'` and no
  `conclusion`. `skipped`, `failed`, and `missing` specialists produce no requests.
- **Check identity and links**: each created check reuses the existing name format
  `CompleteTech Review / <agentId>`, carries a distinct `external_id`
  (`run:<runId>:agent:<agentId>`), pins the run's full `head_sha`, and sets
  `details_url` to `https://<origin>/dashboard/runs/<runId>`.
- **Inconsistent acknowledgment handling**: when the second create response returns a
  mismatched `head_sha`, `createCheckRunClient` rejects with reason `'response'`. The
  first confirmed check remains in `created`, the second agent is recorded in
  `uncertainAgentId`, no third create request is sent, and no automatic retry occurs.
  A repeated `create()` call is refused with reason `'transition'` and sends no
  additional transport requests.

## Limits

- No real GitHub API requests, credentials, or installations are exercised; all HTTP
  exchanges go through an in-memory `fetch` stub.
- Subsequent per-agent check lifecycle updates (`in_progress`, `completed`) and
  reconciliation of uncertain creates are excluded.
- Activation, durable send intent, cross-process coordination, and wiring into the
  live worker pipeline remain out of scope for this replay.
- The public check naming contract and whether failed-but-executed agents should count
  as having run remain owner decisions (issue #393).
