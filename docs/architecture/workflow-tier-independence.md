# Workflow tier independence diagnostic

`POST /workflow-versions/validate` can check reviewer independence when its trusted
tenant policy reader supplies complete resolved pools for the exact workflow key,
workflow version and routing preset. Each readback carries a positive mapping version,
all selectable pool members as canonical model identities and provider fingerprints,
and the preset's required vendor pairs. The API passes these pools to the registry's
`validateIndependentPools` check; it does not resolve candidates or activate a
workflow.

A complete readback that violates identity or vendor independence produces an
`independence_conflict` at the routing node's preset path. The response does not
include pool members or provider fingerprints. A missing, wrong-tenant, stale-workflow,
ambiguous or incomplete readback leaves `independence_unavailable` in the response.
The endpoint remains an incomplete diagnostic because permissions, budget and other
activation checks are still outside this reader contract.
