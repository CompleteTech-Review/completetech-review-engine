# ModelGuard tuple tail comparison

`compareModelOutputTupleTails` is an internal, bounded, offline comparison of
retained tuple properties in decoded ModelGuard object schemas. It reports a
shortened tail with a segment path and the old and new effective capacities.
Prefix item schemas and their values are deliberately ignored; this comparison
covers only whether additional tuple positions remain permitted.

## Supported subset

Object nodes contain `type: 'object'`, a `properties` object, and an optional
`required` list of unique declared property names. Properties may be primitive leaves, nested
objects, or tuple arrays. Primitive leaves are retained only as structural context
and do not produce findings. Tuple arrays contain `type: 'array'`, a fixed
`prefixItems` array, optional boolean `items`, and optional nonnegative safe
integer `maxItems`. Omitted `items` and `items: true` permit tail elements;
`items: false` closes the tail. Omitted `maxItems` is unbounded. A maximum
smaller than the prefix length yields zero effective tail capacity for this
comparison; no general schema satisfiability conclusion is made.

Effective tail capacity is the smaller of the tail allowed by `items` and the
remaining capacity under `maxItems`. A missing capacity is represented as
`null` in diagnostics to mean unbounded. Only reductions on retained paths are
reported. Added and removed properties and changes to prefix item schemas do
not produce findings. Property paths and diagnostics are deterministic across
input property order.

Unsupported keywords, malformed tuple declarations, invalid required lists,
incompatible retained object/tuple shapes, cycles, non-JSON values, and inputs
beyond 20,000 visited values, depth 12, width 1,000, or 512 UTF-16 units per
string or key return one generic `inconclusive` diagnostic without partial
findings. Evidence is capped at `model_inferred`. This helper does not validate
runtime outputs, resolve references, run inference, invoke a provider, execute
a sandbox, or establish full schema compatibility.
