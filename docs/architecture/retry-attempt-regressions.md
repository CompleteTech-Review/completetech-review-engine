# Retry attempt regressions

`compareRetryAttemptRegressions` compares caller-normalized policy inventories
from a base and head revision. Policy identity is `(repository, policyId)`;
source revision, path and line are locations and may move between revisions.
Finite `maxAttempts` counts the initial execution. The caller supplies a positive
safe integer attempt limit. A head policy is reported when a complete comparison
shows a newly introduced policy over that limit, a finite increase from within
the limit to above it, or a change from finite to explicit `null` (unbounded).
Policies already over the limit at base are suppressed. A return within the limit
is reported as recovery.

An omitted `maxAttempts` is a missing observation and remains distinct from
explicit `null`. Missing observations and either incomplete inventory produce an
`inconclusive` result for head policies. A policy ID in another repository is a
different policy. Duplicate identities, malformed values and inventories above
1,000 policies are rejected with a generic error. The helper does not infer a
limit from framework defaults, estimate elapsed time, inspect source code or
mutate inputs. Callers must authenticate and bind both inventories, identities,
and normalized observations to the intended snapshots.

Results are deterministically ordered by repository and policy ID and use the
head source coordinates. Their `static_tool` evidence level is a ceiling for
caller-normalized static observations; it does not attest that source extraction,
tests, executions, drills, load tests or live systems ran. The helper is internal
to `@ctr/evidence` and does not alter shared exports, manifests or UI.
