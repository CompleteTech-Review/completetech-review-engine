# Offline ModelGuard string output bounds

`compareModelStringOutputBounds` compares a narrow subset of caller-decoded
ModelGuard output schemas. Inputs are object schemas with named primitive
properties. String properties may declare `minLength` and `maxLength`; other
primitive properties are ignored. References, compositions, extra keywords,
unsupported property schemas, and invalid bounds make the entire comparison
inconclusive, with no partial diagnostics.

For string properties present in both revisions, the helper reports
`increased-min-length` and `decreased-max-length` when a bound becomes more
restrictive. An omitted minimum means zero. An omitted maximum means unbounded
and is represented as `null` in a diagnostic's prior limit when a finite maximum
is added. Relaxed bounds and added or removed properties do not produce findings.
Diagnostics are ordered by property and then lower bound before upper bound.
Every result and diagnostic carries `model_inferred` evidence and validator
version `1.0.0`.

Bounds must be safe nonnegative integers, and a property's minimum cannot exceed
its maximum. The decoded input graph is bounded to 20,000 visited values, depth
12, 1,000 keys per object or array elements, and 512 UTF-16 units per string or
key. Malformed, cyclic, non-JSON, or oversized graphs throw
`invalid or oversized input`.

This is an offline schema-delta helper. It does not validate live model output,
resolve references, call providers, or change provider adapters. It does not
establish full schema compatibility. Duplicate JSON keys already lost during
caller-side decoding cannot be detected. Focused offline verification uses
`packages/evidence/test/model-string-output-bounds.test.ts` only.
