# ModelGuard tuple contains capacity

`compareModelTupleContainsCapacity(before, after)` compares two normalized
descriptions of the same output tuple. The caller selects the tuple. The
comparison reports a conflict only when some baseline tuple could meet its
own `contains` requirement and no candidate tuple can meet its requirement.
Each side uses its own predicate, domains and length limits.

## Counting matches

A position can match if at least one value in its domain satisfies
`contains`. A position forces a match if every value satisfies it.
Only forced matches below `minItems` contribute to `minMatches`. All
possible matches up to the longest permitted length contribute to
`maxMatches`.

For example, suppose the first position always matches, the second can
match or miss and the third always matches. With lengths two through
three, the achievable range is one through three. A maximum of one
still allows a pair whose second value misses. Raising `minItems` to
three forces matches at indices 0 and 2 and makes that maximum impossible.

For each fixed length, independent choices at mixed positions give every
integer between the two extremes. Appending one position changes the count
by zero or one, so consecutive lengths leave no gaps. The comparison scans
the domains and positions once without enumerating tuples.

Both diagnostics include the violated `limit`, the two candidate counts and
ascending, zero-based `limitingPositions`.

- `newly-impossible-min-contains` means `maxMatches < minContains`. The
  positions are those in the longest allowed tuple that cannot match.
  An empty list means length alone limits the count.
- `newly-impossible-max-contains` means `minMatches > maxContains`. The
  positions are the mandatory matches in the shortest allowed tuple.

Equality is feasible. A feasible candidate or an already impossible
baseline yields a complete result with no diagnostics.

## Normalized input

Each input is a decoded `type: "array"` record with `prefixItems` and an
explicit `contains`. An empty prefix is allowed in this internal format.
The optional `$schema` must be `https://json-schema.org/draft/2020-12/schema`.

- Each position supplies a primitive `const` or a nonempty `enum` of
  distinct primitives. An optional primitive `type` or nonempty union of
  distinct types filters the domain. A type limited to booleans or null
  also defines a finite domain by itself.
- `contains` accepts one primitive `type` and an optional matching `const`.
  Types are `string`, `boolean`, `null`, `integer` and `number`. Numbers
  include integers. Values compare without coercion and signed zeros
  are equal.
- `minItems` defaults to zero. With `items: false`, the prefix length
  caps the tuple even if `maxItems` is larger. Otherwise `maxItems` is
  required. If a longer tuple can extend beyond the prefix, `items`
  must supply a finite domain for each repeated position. Omitted or
  true `items` works only when no tail can occur.
- `minContains` defaults to one and `maxContains` has no default cap.
  All explicit limits must be nonnegative safe integers. To forbid all
  matches, set both limits to zero.

## Limits and evidence

An unsupported input on either side yields one `inconclusive` diagnostic.
This includes unresolved or unbounded tails, effective lengths over 1,000,
empty domains, unsafe integer literals, contradictory intervals,
`uniqueItems: true`, references, composition and unknown keywords.
All declared domains must be supported even if a length cap hides them.
The helper does not evaluate arbitrary subschemas.

Each decoded input is limited to 20,000 visited values, depth 12, 1,000
keys or elements per container and 512 UTF-16 units per key or string.
Cyclic, non-JSON, sparse or oversized graphs throw
`invalid or oversized input`, as in [the contains comparison](model-output-contains.md).

Validator version `1.0.0` returns only `model_inferred` evidence without
literal values. The synthetic fixtures in
`packages/evidence/test/model-tuple-contains-capacity.test.ts` run offline.
The helper does not invoke a model, validate live outputs or establish
Tier 0 sandbox execution.
