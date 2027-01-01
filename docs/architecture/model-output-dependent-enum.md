# ModelGuard dependent enum pairs

`compareModelOutputDependentEnum` compares two decoded, offline object contracts
and reports each newly admitted ordered pair of discriminator and dependent
values. The root object must contain required scalar properties with nonempty,
finite enums. Supported conditional restrictions use `allOf` clauses of the
form `if.properties.<name>.const` with that name in `if.required`, and
`then.properties.<name>.enum`. Every matching restriction applies, so multiple
and overlapping clauses intersect. A condition whose const is outside the
discriminator enum is impossible and has no effect. Equality follows JSON
scalar types, so a string and number with similar text differ.

The comparator considers every ordered pair of distinct properties and checks
the full finite domains against all applicable clauses. Missing required
properties, malformed input, unsupported keywords or clause shapes, changed
property sets or types, cycles, and inputs beyond 20,000 visited values, depth
12, width 1,000, or 512 UTF-16 units per string or key return one
`inconclusive` diagnostic. Pair expansion is capped at 20,000 candidate pairs;
over-limit comparisons also return inconclusive without partial findings.
Findings carry `model_inferred` evidence. This is a finite contract comparison,
not general schema reasoning, prompt execution, model evaluation, or runtime
validation. Evidence is capped at `model_inferred`.

Focused offline verification uses
`packages/evidence/test/model-output-dependent-enum.test.ts`.
