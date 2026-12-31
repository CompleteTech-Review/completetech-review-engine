# Preset PR measurement overlap

`presetPrMeasurementOverlap` is an internal offline report that compares cost and
first verified review measurements for each exact corpus and versioned agent,
preset, and model group. Within a group it matches the full repository and pull
request number, then reports PR counts with both measurements, cost only, latency
only, or neither. It also returns the per-PR flags for inspection.

The report composes `baselineCostEvidenceReport` and
`reviewLatencyByPullRequest` over cloned input rows from one evaluation snapshot.
Cost counts as measured for a PR only when every completed case mapped to that
PR has a cost observation. A recorded zero spend remains measured. Latency
counts when a mapped PR has at least one verified publication, including a
publication after the configured deadline; the late status does not erase the
observed duration. Pending or failed cases alone do not count as latency
measurements.

`incompleteMappingCount` counts completed evaluation cases without a PR mapping.
Such cases are not assigned to a PR category. `incompleteCostCoverage` reports
when the cost helper's group-wide coverage is incomplete; a mapped PR with fully
observed spend can still count as cost measured while another PR or case is
incomplete. The PR universe contains valid mapped PRs only, so `neither`
means a mapped PR with neither an eligible complete cost measurement nor a
verified first review.

Inputs are caller-trusted, tenant-isolated offline evidence. The helper performs
no storage, network access, authentication, billing, threshold evaluation, or
dashboard publication. It assumes mappings and observations accurately describe
their completed cases and does not establish external truth.
