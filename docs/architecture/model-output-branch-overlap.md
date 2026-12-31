# ModelGuard output branch overlap

`inspectModelOutputBranchOverlaps` is an internal, bounded, offline check for
ambiguous `oneOf` output schemas. It reports each pair of closed object
alternatives that accept at least one common object. A diagnostic contains the
zero based branch indices, the sorted property names in a minimal witness, and
whether the branches are partial overlaps or complete duplicates. It never
includes witness values.

The accepted input is a root object containing only `oneOf` with at least two
branches. Every branch is a closed object (`additionalProperties: false`) with
an explicit `required` array. Every declared property must have a primitive
type (`string`, `number`, `integer`, `boolean`, or `null`) and a finite `enum`
whose values match that type. Required names must be unique and declared.
Optional properties can be omitted from a witness.

For each pair, the minimal witness contains the union of both required-name
sets. A required property must exist in both closed branches and its enum
domains must intersect. Empty required sets produce the empty object witness.
Two branches are classified as duplicates only when their required sets and
all property names and enum domains are equal. Otherwise, a valid witness is a
partial overlap. Branch reordering changes indices to match the supplied
`oneOf` order but does not change which schema pairs are reported.

Inputs are bounded to 20,000 visited values, depth 12, width 1,000, and 512
UTF-16 units per string or key. Names use
`/^[A-Za-z0-9_][A-Za-z0-9_.:-]{0,127}$/`. Malformed input, open objects,
implicit required lists, nested or non-enum schemas, cycles, and bound
violations return a single `inconclusive` diagnostic without partial findings.
Evidence is capped at `model_inferred`; the helper does not invoke a model,
execute tools, or claim runtime output validation.

Focused offline verification uses
`packages/evidence/test/model-output-branch-overlap.test.ts`.
