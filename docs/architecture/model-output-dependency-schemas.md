# Offline ModelGuard dependent schema comparison

`compareModelOutputDependencySchemas` compares caller-decoded object schemas
with an explicit `type: object`, a `properties` map, and a `dependentSchemas`
map. Each trigger must name a declared property. Each dependent schema must
contain exactly a `required` list, and every listed dependent must also name a
declared property. Empty lists are valid; list ordering does not affect results.
Duplicate names and malformed lists make the comparison inconclusive.

For each prior trigger, the comparator reports a removed trigger constraint if
the trigger entry disappears. When the trigger remains, it reports each removed
dependent requirement with both names. If a previously conditional dependent is
added to the new top-level `required` list, it reports that obligation as
`became-unconditional`. New triggers and new dependent requirements are outside
this loss comparison. `dependentRequired` is unsupported. Ordinary top-level
required changes are not compared except to recognize a prior conditional
obligation that became unconditional.

Unsupported keywords, references, compositions, undeclared trigger or dependent
names, malformed input, cycles, and values beyond the bounds make the whole
comparison inconclusive with no partial diagnostics. The decoded graph is
bounded to 20,000 visited values, depth 12, 1,000 keys per object or array, and
512 UTF-16 units per string or key. Results and diagnostics carry
`model_inferred` evidence; they do not establish runtime validation or provider
behavior. No schema is inferred or loaded externally. Duplicate JSON object
keys already lost during caller-side decoding cannot be detected.

Focused offline verification uses
`packages/evidence/test/model-output-dependency-schemas.test.ts`.
