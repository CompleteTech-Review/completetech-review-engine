# ScaleArchitect sanitized k6 stress assertions

`assessScaleArchitectStressAssertions` adapts sanitized, caller-trusted k6
threshold observations to the existing ScaleArchitect CI evidence assessor. A
finding carries the admitted scenario, metric and threshold identity. A result
promotes that finding only when its independently attested finding ID, exact
scenario/metric/threshold tuple, installation, repository and reviewed head all
match, and both execution and outcome are explicitly verified. A completed,
verified threshold failure is test evidence. k6 stress results never become
runtime evidence.

A failed job by itself is not a finding association. Missing threshold identity,
an aborted run, a passing or inconclusive threshold, unverified execution or
outcome, a different finding, and a stale observation head all adapt to
inconclusive evidence. Conflicting verified outcomes for the same scenario,
metric and threshold also remain inconclusive. Distinct scenarios sharing a
metric do not match each other's findings. The `complete` flag is preserved so
partial snapshots do not claim that evidence is absent.

The adapter accepts only the listed identity, verification and outcome fields;
strict input validation rejects workload and endpoint details. Its output
contains only the evidence level, opaque evidence references and card/summary
text. It does not select thresholds or generate load.

This is an offline adapter, not authenticated ingestion. The caller must
authorize installation and repository scope, authenticate the CI source,
independently attest the finding association and verification flags, confirm
the current reviewed head, and establish snapshot completeness. No live k6
execution, customer CI integration, current-head authority or publication path
is provided or tested here. The CI and ScaleArchitect maintainers must supply
those integrations and verify them in the customer environment; owner approval
of sanitized fields and source authority remains open under issue #529.
