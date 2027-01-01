# ModelGuard numeric dictionary range comparison

`compareModelMapNumberWidening` compares numeric bounds on retained dictionary values in decoded output schemas. A finding gives the original and new effective bound at one side; the values between those bounds are the range that was excluded before and is newly possible. An absent `afterBound` means that side is now unbounded. Paths are arrays of property segments, preserving names containing dots, and declared properties are traversed independently from dictionary values.

## Supported inputs and limits

The accepted schema subset follows `compareModelOutputMapValues`: inline objects with `properties`, optional unique declared `required` names, boolean `additionalProperties: false`, or primitive-valued `additionalProperties`. Numeric map values may use `minimum`, `exclusiveMinimum`, `maximum`, and `exclusiveMaximum`. Other supported primitive map value types are accepted but do not produce numeric findings. References, composition, unknown keywords, malformed schemas, and incompatible retained object/leaf shapes make the full result inconclusive without partial findings.

Inputs are limited to 20,000 visited values, depth 12, width 1,000, and 512 UTF-16 units per string or key. Property names are non-empty and at most 128 units, matching the map-value comparator. Bounds must be finite. Contradictory or empty ranges are inconclusive. For integer values, inclusive and exclusive endpoints are reduced to their equivalent integer thresholds, so `minimum: 2` and `exclusiveMinimum: 1` are unchanged. Integer bounds outside the safe integer range are inconclusive because JavaScript numbers cannot compare their represented endpoints reliably.

Only a relaxed lower or upper bound is reported. Removing the numeric value schema reports each previously constrained side as unbounded when `additionalProperties` becomes omitted; closing the object does not. Tightened, unchanged, removed dictionary paths, and dictionary value type changes do not produce findings. Diagnostics are sorted deterministically by path and code. Results carry validator version `1.0.0` and `model_inferred` evidence; this offline helper does not invoke inference, validate runtime output, or change runtime schema acceptance. Caller-side decoding may already have discarded duplicate JSON keys.

Focused verification: `packages/evidence/test/model-map-number-widening.test.ts`.
