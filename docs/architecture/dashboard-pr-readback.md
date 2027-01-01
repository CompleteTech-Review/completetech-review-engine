# Optional dashboard PR number readback

The repository review list can optionally include `pullRequestNumber` on each
`DashboardReview`. `database.includePullRequestNumber` in the private identity
configuration defaults to false and accepts only booleans. When disabled, the
response omits the field and the identity role needs no access to
`pull_requests`. When enabled, the existing session, current permission snapshot,
membership, review permission, repository and installation checks still gate the
query. Each number comes from `pull_requests.github_pr_number` joined through
`review_runs.pull_request_id` with matching tenant and repository IDs. A head SHA
is never used to infer a PR.

## Local grants and rollout

The identity login already needs its existing read grant on `review_runs`. To
enable PR numbers, grant only the four columns used to scope and read the PR row:

```sql
GRANT SELECT (id, tenant_id, repository_id, github_pr_number)
  ON public.pull_requests TO identity_service;
```

Use the configured schema and identity role name for the local installation. The
service and cleanup process both read the same private configuration and perform
the same role check. Enable `includePullRequestNumber: true` only after granting
these columns. A missing column grant, table-wide SELECT, or any additional
pull_requests column SELECT causes the role check to fail. Routing can remain
disabled or be enabled independently with its existing exact routing grants.

## Rollback

First restore `includePullRequestNumber: false` in the private bundle and restart
both identity and cleanup processes. Then revoke the four PR column grants:

```sql
REVOKE SELECT (id, tenant_id, repository_id, github_pr_number)
  ON public.pull_requests FROM identity_service;
```

Check a normal repository review read after restart. The default response does
not contain `pullRequestNumber`; no stored review or PR data is changed.
