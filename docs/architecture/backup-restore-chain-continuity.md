# Backup restore chain continuity

`@ctr/evidence` includes an offline comparison for caller supplied pgBackRest inventory
metadata. It checks every baseline backup marked `retained` against the proposed
inventory, following declared prerequisite identities across repository and stanza
boundaries. A complete proposed inventory with a missing prerequisite produces a
`model_inferred` finding; removing an unrelated backup does not affect a retained
recovery point. Repository, stanza and label together form the backup identity, so
labels reused by independent stanzas or repositories remain distinct.

Incomplete inventories produce unresolved ancestor diagnostics because absence cannot
be established from partial evidence. Cycles, contradictory duplicate identities and
invalid prerequisite relationships are diagnosed separately. Identical normalized
duplicate records are treated as one record. Findings and diagnostics have stable
ordering, and common ancestors are traversed once per comparison.

The analyzer trusts the supplied inventory's completeness marker and prerequisite
metadata. It does not inspect a pgBackRest repository, establish that backup contents
are readable, evaluate retention policy, or perform restore drills. Its output is
configuration inference only and must not be represented as a successful restore.
