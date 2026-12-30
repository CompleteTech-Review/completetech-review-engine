# Offline design token composite fields

`compareDesignTokenCompositeFields` is an internal `@ctr/evidence` helper for comparing
caller-normalized typography and shadow tokens across two complete theme inventories.
Each usage provides its expected outer type and the required component names and types;
the comparator does not infer requirements from a design standard.

Tokens may alias another exact key in the same theme. Only the terminal token's outer
type and fields are considered. A diagnostic is emitted when both revisions resolve to
the expected stable outer type, a required field had its expected type before, and that
field is missing or has another type after. New optional fields and fields that were
already absent or mistyped do not create a delta. Diagnostics carry the usage theme,
token key, component, source file and line, plus the terminal token identities and
component type metadata.

Incomplete themes, unknown themes, missing references, alias cycles, unsupported outer
types, absent terminal type information and missing field inventories are returned in
`unresolved`. These cases do not count as clean comparisons. Duplicate themes, token
keys or component names and conflicting usage requirements are rejected. Results are
sorted deterministically and inputs are not mutated. Token values are not accepted.

The comparison is bounded to 500 themes, 20,000 tokens and 5,000 usages per input; at
most 20,000 required fields; 1,024 characters per label; 1,000,000 total label
characters; and 1,000,000 alias resolution steps. It performs no I/O, CSS parsing or
rendering, and makes no visual equivalence claim.

The helper returns raw diagnostics and does not assign evidence provenance. Any
trusted caller must validate and bind its inputs and can cap evidence at `static_tool`.
The comparator alone does not establish that a tool ran or that an inventory is
complete.
