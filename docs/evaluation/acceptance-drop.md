# Local acceptance-drop decision

`acceptanceDrop(previous, current, findingIds, options)` in
`packages/evaluation/src/acceptance-drop.ts` compares two caller-selected,
consecutive feedback precision series points. The caller supplies the affected
finding IDs, a tolerance in the inclusive range 0–1 (absolute precision points),
and a positive integer minimum number of decisive findings. Each observation
must independently meet the minimum. A candidate is returned only when the
previous precision minus current precision exceeds the tolerance. The comparison
uses exact ratios of counts and the shortest decimal representation of the
caller’s tolerance, avoiding floating-point noise at equality.
A recovery, equality, sparse or zero-decision observation, missing point, or
incomplete or different agent, preset, provider, model or pinned revision
returns null. Invalid options, counts, IDs or chronological order throw.

The function captures every documented observation field, both option values, and
each finding ID once. It validates and decides from those captured values, and
candidates include those exact observation snapshots and the captured finding IDs,
sorted and deduplicated for stable results. Sparse ID arrays are invalid; an empty
list is allowed. IDs are caller-provided references, not inferred causes or
verified links. The caller must
select the correct adjacent points and affected IDs, and obtain trusted group
provenance. The series consists of inclusive as-of snapshots over the same
caller-selected cohort, as described in [feedback precision series](feedback-precision-series.md).
This calculation does not search past gaps, choose thresholds, query data, send
alerts or wire a dashboard. Those production responsibilities remain separate.
