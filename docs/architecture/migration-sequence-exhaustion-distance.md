# Migration sequence exhaustion distance

`compareMigrationSequenceExhaustionDistance` compares caller-normalized migration
inventories and reports a decrease in the number of configured values a
noncycling integer sequence can reach. It remains an internal offline helper in
`@ctr/evidence`.

## Reachable capacity

A retained sequence needs explicit `cycle: 'no-cycle'`, a nonzero integer
`increment`, a declared `start` or `restart`, and the bound in the direction of
the increment (`maxValue` for positive increments and `minValue` for negative
increments). `restart`, when present, is the effective starting value.

For an ascending sequence, capacity is
`floor((maxValue - start) / increment) + 1`. For a descending sequence it is
`floor((start - minValue) / abs(increment)) + 1`. The endpoint is inclusive;
when it is not reached exactly, the last reachable value is still counted.
The calculation uses `bigint` and never enumerates sequence values. A diagnostic
is emitted only when the after count is lower, including when changes to start,
increment and bound together appear individually compensating. Bound changes
that preserve or increase the reachable count are quiet.

Explicit one-to-one renames match identities across snapshots. Identities are
case-sensitive `(schema, name)` tuples. Added and removed sequences are ignored.
Incomplete inventories produce one inconclusive result. Unknown cycle mode,
cycling definitions, and definitions missing required metadata produce
per-sequence inconclusive results rather than a guessed capacity.

## Validation and evidence limits

Each inventory and the rename list is limited to 10,000 entries. Identities are
nonblank strings up to 256 characters. Integer metadata is canonical decimal
text up to 256 characters. Sources are 1 to 100 unique relative path and line
references, with paths up to 512 characters and positive safe-integer lines.
Duplicate definitions and ambiguous renames are rejected. Results and source
references are deterministic and inputs are not mutated.

Provenance reports `static_tool`. The caller is responsible for normalized
migration facts and source attribution. This helper does not parse or execute
SQL, connect to a database, inspect current sequence state, predict when a
sequence will exhaust, or claim that a database currently has any particular
remaining capacity. It does not change execution or public exports.
