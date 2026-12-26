# Tier 2 preview evidence status

Issue #899 requests Playwright, axe, ZAP and k6 adapters in customer CI. Main
already has bounded JUnit normalization and an evidence runtime that normalizes
selected reports before encrypting and storing them. A synthetic Tier 2 JUnit
case in `packages/evidence/test/runtime.test.ts` exercises this existing path;
it is not a real Playwright report or proof of execution. The caller supplies
and must verify the tool identity, execution, tenant, repository and head.

The customer CI runner and registry (the dependency CTR-E16-F02-T01) are not
present. There are no Tier 2 tool adapters or target authorization enforcement
here. A URL supplied to a test or scanner alone cannot enforce its network
scope: redirects, subresources, tool configuration and customer scripts can
also direct traffic. The runner integration must enforce customer-authorized
environment scope at the execution boundary and fail closed, including those
paths, before enabling these tools. The customer must provide and authorize the
environment and any credentials. No environment is selected by default here.

JUnit normalization is a reusable building block only. The existing runtime
does not accept axe, ZAP or k6 reports as their native formats, and Playwright
trace handling is deferred in [the JSON normalizer](json-normalizer.md).
The runner and evidence integration must choose and validate supported reports,
normalize every output before upload, preserve failures and incomplete runs,
and establish trusted provenance and head binding. End-to-end acceptance needs
customer CI, installed tools and an authorized preview environment; the offline
test establishes none of these.
