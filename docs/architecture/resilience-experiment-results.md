# ResilienceGuard experiment result projection

`assessResilienceGuardCi` projects normalized experiment results into one finding's
evidence level, references and card/summary text. The input is a local data contract;
it does not execute fault plans or connect to Actions, alerts, check runs or other
live adapters.

Each experiment carries tenant, installation, repository and head identity. Every
experiment must match the supplied review scope, and the finding head must match it
too. A separate trusted `links` list maps an exact `experimentId` and `checkId` pair
to a finding. Check names are descriptive only, so checks with the same name in
different experiments cannot accidentally share attribution. Duplicate pair links
and mappings to unknown experiments are rejected.

Only a `test` check with status `reproduced` can raise evidence to
`test_reproduced`; only a `runtime` check with status `verified` can raise it to
`runtime_verified`. Setup failures, interrupted runs, passing checks, inconclusive
checks, mismatched links and checks with incompatible source/status pairs do not
promote evidence or contribute references. Existing stronger evidence is retained.
References from matched checks are deduplicated and sorted.

`discoveryComplete: false` suppresses all promotion and reports availability as
unknown, even if some results were collected. A complete empty experiment inventory
reports that no CI evidence is available. Setup failures, interrupted runs and
passing checks are called out as non-reproducing outcomes when present.

The adapter assumes the caller has authenticated the normalized source and
independently verified the trusted link mapping, result status, tool execution,
freshness and discovery completeness. The adapter validates the supplied tenant,
installation, repository and head values, but cannot establish that they came from a
trusted GitHub installation or that the checks actually ran. Production ingestion,
source authorization and mapping governance remain open integration work.
