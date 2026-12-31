# ModelGuard output branch type drift

`compareModelOutputBranchTypeDrift` compares explicit scalar type declarations
for caller supplied consumer paths across matched discriminator branches. A
`newly-admitted-incompatible-type` diagnostic identifies the branch ID,
discriminator path and value, consumer path, and newly admitted non-null scalar
type that the consumer does not accept. It compares each branch separately;
unchanged union types across all branches do not hide a branch-local change.

Inputs use the same normalized branch identity and segment paths as
`model-output-branch-requirements`: one discriminator path, shared required
paths, and branches with unique IDs and discriminator values. Each branch
provides required paths and explicit `{ path, types }` declarations. Consumers
provide a path and explicit accepted scalar types. A consumer path is compared
only if it remains required both before and after; its scalar declaration must
be present in both revisions. The `null` type is excluded from the comparison.
Supported non-null types are `string`, `number`, `integer`, and `boolean`.
An expected `number` accepts declared `integer`; an expected `integer` does not
accept declared `number`.

Only types newly present after the change and incompatible with the consumer
expectation are reported. Existing incompatible types in the baseline are not
repeated. Safe narrowing does not produce a diagnostic. Missing declarations
for a path required in either revision, malformed or ambiguous branch maps,
changed discriminator paths, unsupported types, invalid paths, cycles, and
bound violations return one `inconclusive` diagnostic. Dotted property names
remain single path segments. Inputs are bounded to 20,000 visited values, depth
12, width 1,000, and 512 UTF-16 units per string or key. Results are
deterministically ordered and capped at `model_inferred`.

This internal offline comparison does not invoke a model provider, generate or
resolve schemas, validate actual model output, or establish general JSON
Schema compatibility. It does not change shared exports or live execution.
Focused verification uses
`packages/evidence/test/model-output-branch-type-drift.test.ts`.
