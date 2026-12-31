# ModelGuard dependent property capacity

`compareModelDependentPropertyCapacity(before, after)` compares two decoded
output schemas offline. It checks whether the minimum number of distinct
properties forced by an optional field now exceeds `maxProperties`. For example,
if `a` requires both `b` and `c`, and each requires `d`, supplying `a` forces
four properties. Lowering the cap from four to three rules out `a`. Either
`b` or `c` can still appear with `d`.

## Comparison

At each retained object path, first follow explicit `dependentRequired` edges
from all `required` names until no new name is reached. This is the base.
Count each name once, even on cycles, self references and shared paths.
Equality with the cap fits. An omitted cap allows any count.

- `newly-impossible-base` means the base fit before and now exceeds the cap.
  This produces one finding at that path and suppresses trigger findings there.
- `newly-impossible-trigger` means the base still fits, but including the named
  optional property now forces too many properties. Each declared name outside
  the new base is a candidate, even without outgoing edges. Follow its edges
  until reaching previously counted names and add only the new names to the
  base. Compare against the same field under the old requirements and cap.

Only retained property names and object paths are compared. Added or removed
names can still change the count for a retained field. An impossible old base
precludes any new conflict at that path. Nested objects are checked locally,
without propagating child conflicts to ancestors or assuming the parent occurs.

Findings include the candidate's exact `minimumProperties` and `maxProperties`.
The witness shows up to 16 distinct names, with `requiredBy` naming the first
predecessor or `null` for the trigger and explicit required roots. Trigger
additions come first, then the base. Each traversal uses breadth-first order
with sorted roots and targets. `witnessTruncated` signals omitted entries.
Diagnostics use UTF-16 code unit order by path segment and then trigger.
The root path is `[]`, and a dot in a name stays in that segment.

## Input and evidence limits

The [dependentRequired subset](model-required-dependencies.md) extends here
with an optional nonnegative safe integer `maxProperties` per inline object.
Objects require `type: 'object'` and `properties`. Both `required` and each
dependency list must contain unique declared names. Triggers must be declared.
Property names match `/^[A-Za-z0-9_][A-Za-z0-9_.:-]{0,127}$/`. Leaves contain
only a primitive type (`string`, `number`, `integer`, `boolean` or `null`).
Each decoded input allows 20,000 visited values, depth 12, width 1,000 and
512 UTF-16 units per string or key.

References, composition, arrays as schemas, legacy `dependencies`,
`dependentSchemas`, extra keywords, incompatible retained object/leaf shapes,
malformed or oversized input, cyclic input data, sparse arrays, accessors and
proxies yield one `inconclusive` diagnostic and no partial findings. Duplicate
object keys lost during decoding cannot be detected.

This internal helper records validator version `1.0.0` and `model_inferred`
evidence on the result and `model_inferred` on each diagnostic. It makes no
claim about full schema satisfiability or model behavior. It runs no model,
provider, sandbox or schema code and leaves package exports unchanged.
