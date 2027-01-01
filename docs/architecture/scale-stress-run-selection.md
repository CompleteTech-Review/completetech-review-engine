# ScaleArchitect stress run selection

`assessScaleArchitectStressRunSelection` adapts sanitized k6 threshold
observations when CI has multiple attempts for one finding. Its input contains
the authorized review scope, a model inferred finding and its exact scenario,
metric and threshold assertion, a selection, observations tagged with a run ID,
and a completeness flag. The selection must repeat the finding ID, reviewed head
SHA and exact assertion and names the one run whose observations may be assessed.

Only observations carrying the selected run ID reach
`assessScaleArchitectStressAssertions`. Its existing checks still require exact
finding, head and assertion association, verified execution and outcome, a
completed run and a uniquely consistent failed threshold. A pass cannot be
upgraded by a failure from a superseded attempt; an aborted selected run cannot
borrow verification from another attempt. Conflicting completed outcomes in the
selected run remain inconclusive.

An empty selected run is treated as no matching CI evidence. The `complete` flag
describes discovery of the supplied snapshot: complete empty discovery says no
CI evidence is available, while incomplete empty discovery says availability is
unknown. Cards and summaries use the same text.

This module is an offline projection. It does not authenticate CI or selection
authority, authorize installation or repository access, establish current-head
freshness, attest finding associations, or determine whether discovery is
complete. Callers must supply sanitized local observations and perform those
checks independently. It does not run load generation and does not add exports
or live wiring.
