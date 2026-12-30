# Offline model probe requirement batches

`validateProbeRequirementBatch` is a pure entry point for checking one synthetic
configuration using one tenant-scoped input assembled by trusted code. The caller
supplies the tenant UUID, complete alias requirements, an exact-version model and
connection snapshot, and probe observations. The function does not read the
registry, authenticate the caller, invoke a provider, write registry state, approve
a source, or admit a production route.

The validator resolves aliases once through `validateModelAliases`. Each resolved
alias retains its own capability requirements and is checked against its pinned
`modelId`/`modelVersion` and `connectionId`/`connectionVersion` target. An
observation is usable only when all four target fields match. Exactly one matching
observation must exist for a route; duplicate observations are ambiguous and count
as missing evidence. Checks from separate partial observations are never combined.
Aliases may name the same route, but each alias requirement is evaluated
independently.

The result contains at most 128 routes and three capability statuses per route:
`verified`, `missing`, or `insufficient`. It includes alias, model and pinned route
identity, but no prompt, tool arguments, response content, credentials, or provider
errors. Overall success requires every check on every resolved route to be verified.
An empty requirement list validates vacuously; callers must provide the complete
configuration requirements.

The tenant field scopes this pure input contract but does not establish tenant
authorization. Trusted integration code must obtain the snapshot and observations
for the authenticated tenant and exact workflow. Production activation must retain
its existing authorization and admission checks. Live probes, registry writes,
source approval, and production route admission are outside this entry point.
