# ModelGuard tuple numeric bounds comparison

`compareModelTupleNumericBounds` is a bounded, offline comparison of numeric restrictions in the declared JSON Schema Draft 2020-12 subset used by `compareModelOutputTupleSchemas`. The root declares `https://json-schema.org/draft/2020-12/schema`; nested objects use typed property segments and `prefixItems` use typed tuple index segments.

Only the same `number` or `integer` primitive at the same retained tuple position is compared. A newly introduced minimum or maximum is reported as `newly-constrained-minimum` or `newly-constrained-maximum`; a stronger existing restriction is `tightened-minimum` or `tightened-maximum`. Equal endpoints become tighter when inclusivity changes to exclusivity. Widened or removed bounds, added tuple positions, and changes between numeric primitive types do not produce numeric diagnostics. Properties can contain nested objects and tuples; homogeneous array schemas are outside this subset.

Bounds must be finite. Inclusive and exclusive keywords on one side reduce to the effective stricter bound. Impossible intervals, references, ambiguous compositions, unsupported schema keywords, malformed schemas, cycles, and values beyond 20,000 nodes, depth 12, width 1,000, or string length 512 return one `inconclusive` diagnostic without partial findings. Diagnostics are sorted by typed path and then code.

Evidence is always `model_inferred`. No model output was sampled; this helper makes no provider calls and does not change model invocation or output validation policy.
