# Consistent inputs for feedback acceptance-drop alerts

`detectFeedbackAcceptanceDrops` snapshots the tenant-scoped request before it
computes either the precision series or affected finding IDs. Each finding's
validated attribution fields and nested model provenance, each validated
feedback signal, both observation boundaries, and both alert options are read
once into local values. Scoring, grouping, tolerance comparison, and finding
attribution all use those same values.

This keeps a candidate's acceptance-drop rate and its finding IDs tied to the
same observations and full agent, preset, provider, model, and model revision
identity. Caller getters or mutations during evaluation cannot move a signal
across a boundary or a finding between model groups. Timestamp comparisons keep
fractional-second precision, and signal deduplication and redelivery handling
remain the precision scorer's existing behavior. Tenant ownership is checked
before any record reaches the scorer.

The guarantee covers one synchronous calculation. It does not fetch or persist
feedback, select a production tolerance, or deliver or display alerts.
