# Pool selection equivalence

`validateIndependentPools` promises that every selectable one-member-per-tier
combination satisfies the same independence rules as
`validateIndependentVotes`. The focused test
`packages/model-registry/test/pool-selection-equivalence.test.ts` checks this
promise using bounded synthetic data.

The deterministic generator covers pools with two and three tiers and two
members per tier. It exhausts binary provider-fingerprint assignments, then
checks unrestricted tier pairs, adjacent required pairs, reversed pair order,
and a non-adjacent pair. For each case it enumerates every selection, compares
pool validation with vote validation, and independently calculates expected
collisions from duplicate canonical identities and equal provider fingerprints
for required pairs. Pool and member permutations check order independence.

Hand-calculated cases cover aliases in one tier that share a canonical model,
fallback-only provider collisions, and provider fingerprints that differ even
when canonical model identity is shared. The alias validator is also exercised
with equivalent synthetic snapshots, including provider and canonical identity
collisions. Names and fingerprints are invented fixtures; no registry data is
read or mutated.

This coverage tests the offline validators only. It does not establish that
production snapshots, identities, fingerprints, tier mappings, or vendor-pair
policy are correct; trusted registry inputs remain the responsibility of their
producer.
