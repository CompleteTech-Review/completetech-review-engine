# Structured log discriminator collisions

`compareLogDiscriminatorCollisions` compares caller-normalized `before` and
`after` inventories. Each inventory carries a versioned structured-log
contract, an explicit completeness flag, and producer declarations containing a
stream identity, stable event identity, event name, discriminator field, typed
literal or unknown value, and source position.

The comparator reports an `after` discriminator group when it contains at least
two stable event identities and was not already ambiguous in `before`, or when
the group adds a newly affected event identity. A repeated producer for one
stable event contributes all unique source positions but does not create a
collision by itself. Stream and discriminator field are part of the group key;
literal type is also part of the key, so numeric `7` and string `"7"` remain
distinct. Renaming a literal removes it from its old group.

Every known discriminator must refer to a required, non-null declared event
field of the same primitive type. Missing events or fields, optional or nullable
fields, mismatched field types, dynamic values, and incomplete inventories are
returned as uncertainty. The result is
`inconclusive` whenever any uncertainty remains; known collisions are still
reported. Exact duplicate records at the same event identity and source
position are deduplicated. Conflicting duplicates at that identity and position
are rejected.

## Input bounds and evidence boundary

Inputs accept plain object declarations, ASCII identifiers and versions up to
128 characters, safe positive source lines, relative source paths up to 512
characters, at most 1,000 contract events, 10,000 total contract fields, and
10,000 producer records per inventory. Invalid or oversized input throws the
generic `invalid input` error. Result groups, events, positions, and uncertainty
records are deterministically sorted. Reports contain declarations and source
positions only; they never include sample payloads.

This is bounded offline static evidence with `evidenceCeiling: static_tool`.
It does not inspect emitted logs, execute tools, send telemetry, establish
provenance, or prove that caller inventories are complete or bound to a
particular source snapshot. Those input limits and evidence boundaries remain
the caller's responsibility.
