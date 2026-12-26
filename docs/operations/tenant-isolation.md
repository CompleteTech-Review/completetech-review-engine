# Tenant isolation checks

<!-- ctr-key: CTR-E21-F03-T01 -->

The **Tenant isolation nightly** workflow runs at 03:17 UTC daily and can be run
manually. It exercises the restricted PostgreSQL role's cross-tenant table matrix,
installation token cache scopes, in-memory tool result cache tenant keys, worker routing and handoff, permission snapshots,
API authorization and identity denial, and the telemetry privacy projection. The report guard requires every selected file to
contain passing tests, no skips, and the named isolation assertions. For SQL it
requires the live inventory and restricted role assertions plus one cross-tenant CRUD case for
`tenants` and every table with a `tenant_id` column in the committed migration
catalog. Missing, duplicate or unexpected table cases fail the check.
The **Evidence operator contract** workflow runs at 03:37 UTC daily and can also be run manually.
It requires PostgreSQL and LocalStack evidence storage, signed download and KMS
context checks. Check both workflow histories for a completed run each day. Scheduled
GitHub Actions can be delayed or missed. Run a missed check manually.

The API authorization checks include a permitted request, fabricated identity claims,
and a cross-tenant request that cannot reach its handler. Their resolver and audit
store are mocked; they do not establish authorization for deployed log queries.
The installation cache checks use mocked token transport. The tool result cache checks concurrent tenant keys, hits and failed execution; this internal cache trusts its caller to authorize the tenant and is not itself an authorization boundary. The worker tests cover routing and
reject a different tenant in the delivery, admission result or retained handoff
without acknowledging the message. These checks use mock queue and workflow
clients. The snapshot checks require an empty repository filter for a different
tenant, session, user, app namespace or app ID. The shared SQS transport and queue infrastructure do not implement tenant-specific broker access controls, and the repository does not implement a tenant log query service. Broker access controls and per-tenant log query authorization need implementation and independent coverage before cross-tenant access can be claimed to fail everywhere.
LocalStack does not establish deployed AWS IAM or production storage policy.
Queue handoff identity is separately tracked in draft PR #1387. Additional
negative tests and production-like validation are needed before claiming all
cross-tenant access is prevented.
