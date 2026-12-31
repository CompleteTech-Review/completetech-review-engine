# Offline ModelGuard integer lattice check

`compareModelOutputIntegerLattice` compares retained inline integer properties
inside caller-decoded object schemas. It detects fields whose nonempty numeric
interval contains no permitted multiple. A newly impossible field is reported
as required or optional according to requiredness along its object path; the
diagnostic includes a feasible integer witness from the prior schema. A field
already impossible on both sides is reported without a witness. If that field
becomes required, either directly or because an enclosing object becomes
required, it uses `newly-required-already-impossible-property` without a
witness to show that the required schema has no valid output.

Inclusive bounds must be safe integers. `multipleOf` must be a positive safe
integer and defaults to one. Numeric exclusive bounds may be fractional; they
are converted to the first or last integer admitted by the open endpoint.
Endpoint and divisibility comparisons use `bigint`, including for negative
ranges and adjacent endpoints. Fractional inclusive bounds, invalid numeric
constraints, references, compositions, enum/const constraints, and unsupported
schema keywords make the full comparison inconclusive. Nested inline objects
are supported, and diagnostics are sorted by path.

Results use validator version `1.0.0` and are capped at `model_inferred`. The
decoded input graph is bounded to 20,000 values, depth 12, 1,000 keys per
object or array, and 512 UTF-16 units per string or key. The helper is internal
and offline: it does not invoke a model, validate generated output, resolve
references, or establish runtime behavior. Duplicate JSON keys already lost
during caller-side decoding cannot be detected. Focused verification uses
`packages/evidence/test/model-output-integer-lattice.test.ts`.
