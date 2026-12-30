# Migration sequence and integer column fit

`compareMigrationSequenceColumnFit` compares complete, caller-normalized before
and after inventories. Each column has a qualified schema, table and column
identity, resolved inclusive integer bounds, and an explicit qualified sequence
link. Each sequence has a qualified identity, starting point, nonzero increment,
minimum, maximum and `cycle: false`. Decimal strings preserve values outside
JavaScript's safe integer range. The helper applies no SQL and is package-local
to `@ctr/evidence`.

For each retained column, the helper calculates the reachable extremes from the
sequence start and step, stopping at the last value not beyond the sequence
minimum or maximum. It reports `sequence-column-fit-lost` only when all reachable
values fit the prior column bounds and at least one reachable value exceeds the
after bounds. Columns sharing a sequence are checked independently; all
identities are schema-qualified. A missing linked sequence on either side emits
`sequence-column-fit-unknown`. Results are ordered by qualified column identity
and migration sources are sorted deterministically.

Inputs are limited to 10,000 columns and 10,000 sequences per side, 256
characters per identity or integer, and 100 unique migration sources. Incomplete
inventories and malformed or duplicate records are rejected. Cycling sequences
are rejected because their reachable value behavior is not represented by this
comparison.

This is static evidence about declared sequence settings and declared integer
bounds only. It does not inspect rows, predict the next value or time to failure,
verify inventory completeness or provenance, execute SQL, or establish that a
sequence is actually used by an application. The caller must supply resolved
bounds and explicit links from normalized inventories. An existing mismatch is
not reported as newly introduced. The maximum evidence level is `static_tool`.
