# RaceWatch sharded detector inventory

`assessRaceWatchShardInventory` checks a trusted expected roster keyed by
(detector, run ID, shard ID) against normalized reports for the current head.
The inventory rejects unexpected identities and conflicting repeats. Repeated
reports with the same content are deduplicated even when findings or access
pairs are reordered. Matching and evidence ranking remain the responsibility of
`assessRaceWatchFindings`.

A roster identity is covered only when a report for that exact detector, run,
and shard is present. A successful report with no findings is covered and can
establish an empty observation set. An omitted expected shard makes the snapshot
incomplete, so no finding can be promoted and the availability message is
unknown. Head scope is validated by the existing assessor. Because each detector
finding must contain its complete pair in one report, observations from separate
shards cannot combine to reproduce a finding.

The caller supplies the trusted roster, normalized current-head reports,
execution attestations, mappings, and finding associations. This helper does not
read raw reports, execute detectors, authenticate producers, or establish that
the supplied roster is authoritative.
