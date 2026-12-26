# Optional dashboard routing details

In the tenant dashboard, choose **Show reviews** under a repository to see up to 50 recent reviews identified by head SHA. Expanding a repository refreshes reviews 15 seconds after each request finishes and checks the current session before and after each request. Requests never overlap; closing the view or leaving the page stops polling. A failed refresh clears the previous results and retries. The dashboard clears its contents if the session changes or the permission snapshot expires. The detail view shows the persisted routing decision and any optional metadata supplied at recording time. It cannot run agents or change routing. The API returns only the 50 most recent reviews for each repository, without PR numbers; it cannot establish a complete organization overview or link each review to a PR view. Blocked PRs without a review and older reviews are not represented.

## Deployment

Route `GET /tenants/:tenantId/repositories/:repositoryId/reviews` to the identity service through the same HTTPS origin as the existing tenant authentication routes. Preserve the protected session cookie and disable caching. The service enforces tenant, repository, current membership and `review_read` authorization on every read.

The optional flag `database.includeRouting` in the private identity bundle defaults to false and accepts only booleans. When disabled the service omits `routing` and the dashboard shows review status and decision alone. When enabled, a missing record returns `routing: null`. The dashboard distinguishes that case from a disabled projection.

Deploy migration 0066 first. Give the identity login only the additional column-level SELECT grants on `review_run_routing` for `tenant_id`, `review_run_id`, `head_sha`, `snapshot_id`, `decision` and `floor_depth`. Coordinate the grant and configuration change for both the identity service and cleanup process. An enabled role missing the required grants and a disabled role retaining extra grants both fail the role check. A separate preconfigured login allows a coordinated cutover. Confirm access with an authorized repository and a denied repository.

To roll back, restore the prior bundle and its matching login or revoke the six column grants while disabling the flag. Restart both processes and check ordinary review reads. Existing routing records remain intact.
