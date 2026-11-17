---
'@ctr/review': minor
'@ctr/github-app': minor
---

Add the aggregate check-run lifecycle. `createAggregateCheckLifecycle` drives the one
`CompleteTech Review` check for a run strictly through queued, in_progress and
completed (with the composer's conclusion and output), and attaches the dashboard run
URL (`/dashboard/runs/<runId>`) as `details_url`. `createCheckRunClient` is the
GitHub transport: it mints a `checks: write` installation token scoped to one
repository and sends the check-run POST and PATCH requests, validating each response.
