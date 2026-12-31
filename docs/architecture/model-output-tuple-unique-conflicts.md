# ModelGuard required tuple uniqueness conflicts

`compareModelOutputTupleUniqueConflicts` compares caller-decoded object schemas
for newly impossible required tuple prefixes. It reports a property and the
zero-based positions in a Hall-deficient subset when `uniqueItems: true` leaves
those mandatory positions too few distinct enum values. A bounded bipartite
matching check permits reassignment, so overlapping domains are assessed across
positions rather than by counting the full union of values.

The supported subset is deliberately narrow: object properties are nonempty
arrays with explicit `prefixItems`, a safe integer `minItems`, and boolean
`uniqueItems`. Every prefix position has a primitive `type` or nonempty union
of primitive types and a nonempty explicit enum of unique primitive values.
Only required properties with uniqueness enabled are checked, and only indices
below `minItems` are mandatory; later prefix positions are optional. `minItems`
must fit within the prefix. Enum identity follows JSON values: strings,
booleans, null, and numbers are distinct by JSON type, while integer and number
schemas refer to the same numeric JSON value. Enum members are required to be
primitive, and only members matching a position's declared type are retained
(integer members also match `number`). A mandatory position with no matching
enum member is reported as impossible.

A diagnostic is emitted only when the candidate is impossible and the retained
baseline property was not already impossible while required and unique. Removing
`uniqueItems`, making a property optional, or having a feasible matching produces
no finding. Malformed or unsupported input yields one `inconclusive` diagnostic
without returning enum members or model outputs. The decoded graph is limited
to 20,000 visited values, depth 12, 1,000 object keys or array entries, and 512
UTF-16 units per string or key. Prefixes and enums are each limited to 64
members. Cyclic, sparse, non-JSON, or oversized inputs are inconclusive.

This offline comparison does not call a model or prove full schema
satisfiability. It assumes the caller supplied complete schemas and does not
inspect additional schema constraints. Results use `model_inferred` evidence,
validator version `1.0.0`, and deterministic property and position ordering.
Focused verification uses
`packages/evidence/test/model-output-tuple-unique-conflicts.test.ts`.
