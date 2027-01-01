# Optional dashboard routing details

In the tenant dashboard, choose **Show reviews** under a repository to see up to 50 recent reviews identified by head SHA. Expanded repositories share a refresh cycle. Each cycle starts at least 15 seconds after the last one finishes. It checks the session, loads up to three repositories in turn and checks the session again before showing results. First reads have priority except when a full batch of new registrations arrives in a cycle and loaded panels are waiting; then one turn goes to a first read and the rest rotate through loaded panels. Closing a panel cancels its request. Leaving the dashboard stops polling. See [review polling fairness](review-polling-fairness.md) for the rotation details.

Visible windows for the same tenant take turns using Web Locks and local storage. They share only deadlines, failure counts and temporary window IDs. More windows or repositories mean longer waits between updates. Without Web Locks, storage alone provides best-effort coordination. If storage is unavailable, each window manages its own cooldown.

A 401 or 403 from a session or review request stops polling immediately and clears the dashboard. A temporary refresh failure clears previous results and retries. Each polling request has 10 seconds to finish, including reading the response body. A timeout aborts the request and stops the cycle, as does a 429, 503 or network failure. The wait starts at 15 seconds and doubles on successive failures up to five minutes. A longer Retry-After extends the wait up to one hour. A repository that interrupted a batch moves behind untried repositories and retries separately so other results can pass the final session check. The API does not report when GitHub's rate limit resets, so the wait is an estimate.

The dashboard clears its contents if the session changes or the permission snapshot expires. The detail view shows the persisted routing decision and any optional metadata supplied at recording time. It cannot run agents or change routing. The API returns only the 50 most recent reviews for each repository, without PR numbers; it cannot establish a complete organization overview or link each review to a PR view. Blocked PRs without a review and older reviews are not represented.

`apps/web/test/tenant-dashboard-routing.test.tsx` renders the dashboard in jsdom
with fake timers and mocked session and review responses. It checks two review
heads with distinct selected and mandatory agents, risk, depth, tier assignments,
fusion membership and justifications, ensuring each set stays under its own
review. Subsequent refreshes cover a missing record (`routing: null`), omitted
optional metadata, and a denied review request; the test checks that stale fields
disappear, the missing-record message appears only for `null`, and denial clears
the visible routing details.

## Deployment

Route `GET /tenants/:tenantId/repositories/:repositoryId/reviews` to the identity service through the same HTTPS origin as the existing tenant authentication routes. Preserve the protected session cookie and disable caching. The service enforces tenant, repository, current membership and `review_read` authorization on every read.

The optional flag `database.includeRouting` in the private identity bundle defaults to false and accepts only booleans. When disabled the service omits `routing` and the dashboard shows review status and decision alone. When enabled, a missing record returns `routing: null`. The dashboard distinguishes that case from a disabled projection.

Deploy migration 0066 first. Give the identity login only the additional column-level SELECT grants on `review_run_routing` for `tenant_id`, `review_run_id`, `head_sha`, `snapshot_id`, `decision` and `floor_depth`. Coordinate the grant and configuration change for both the identity service and cleanup process. An enabled role missing the required grants and a disabled role retaining extra grants both fail the role check. A separate preconfigured login allows a coordinated cutover. Confirm access with an authorized repository and a denied repository.

To roll back, restore the prior bundle and its matching login or revoke the six column grants while disabling the flag. Restart both processes and check ordinary review reads. Existing routing records remain intact.

## Organization overview panels

The dashboard identifies spend, provider health and model coverage as unavailable.
It does not yet have an authorized organization-wide data source for these panels.
The dashboard preview presents fictional values only. Its spend labels follow the
definitions in [spend telemetry](spend-telemetry.md); the amounts overlap and are
not a total to add together. Provider and model states in the preview are examples,
not connection tests or evidence of availability.

A production overview still requires tenant-scoped, authorized feeds for spend and
provider health and coverage, including their reporting period, freshness and failure
semantics. The existing spend snapshot is a calculation over caller-supplied ledger
rows, not a dashboard endpoint. The review list is repository-scoped and cannot
supply organization-wide totals. Until those integrations and their access boundaries
are implemented and verified, the live panels do not display values.
