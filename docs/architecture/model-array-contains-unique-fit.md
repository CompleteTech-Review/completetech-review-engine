# ModelGuard required arrays with unique matches

`compareModelArrayContainsUniqueFit(before, after)` compares decoded output
schemas offline. For example, an array may allow three distinct items and
require three entries. If only one item matches `contains`, raising
`minContains` from one to two makes the array impossible under `uniqueItems`.
The reverse shortage matters too. If at most one match is allowed, three
unique entries require at least two distinct nonmatches.

## When a finding is new

The helper compares properties present in both revisions. A candidate property
must be required and have `uniqueItems: true`. It must admit an array if either
uniqueness or the entire `contains` constraint is removed, yet admit none with
both in force. This excludes disjoint domains with a positive match minimum,
a match minimum above `maxItems`, and [insufficient total item capacity](model-output-empty-array-domain.md).
An already impossible required baseline property suppresses the finding.
Making an optional property required can introduce a finding.

The helper filters each enum by its own declared types, then partitions the
item values by membership in the filtered `contains` enum. JSON strings,
numbers, booleans and null stay distinct. Integer and number share numeric
identity, including signed zero. With uniqueness, the two partition sizes
give the capacities for matches and nonmatches. With repetition, a nonempty
partition has unlimited capacity.

Let `M` be the matching capacity capped by `maxContains` and `N` the nonmatching
capacity. At least `minContains` matches must fit in `M`. Each possible match
count can be padded with zero through `N` nonmatches, so the attainable lengths
span `minContains` through `M + N`. This interval must intersect the allowed
item lengths. The check never enumerates lengths or constructs model outputs.

## Supported input and limits

- Both roots declare `type: "object"` and `properties`. Optional `required`
  lists contain unique declared names. Both roots may omit `$schema` under
  modern [contains semantics](model-output-contains.md), or both must specify
  the same JSON Schema 2019-09 or 2020-12 dialect.
- Each property declares `type: "array"` with inline `items` and optional
  `contains`. Each of these subschemas has a nonempty enum of up to 64 unique
  JSON scalars and an explicit primitive type or nonempty union of distinct
  primitive types as in the [tuple check](model-output-tuple-unique-conflicts.md).
- Uniqueness defaults to false. Limits are nonnegative safe integers.
  `minItems` defaults to zero and `minContains` to one when `contains` is present.
  Explicit zero is respected. Missing maxima are unbounded. Without `contains`,
  valid match limits have no effect.
- Each input allows 20,000 visited values, depth 12, 1,000 entries per container
  and 512 UTF-16 units per string or key. Property names follow
  `^[A-Za-z0-9_][A-Za-z0-9_.:-]{0,127}$`. Decoding may already have discarded
  duplicate keys or rounded numbers.
- Unsupported siblings, composition, references, tuples, extra keywords,
  inverted item or active match intervals, malformed data and exceeded bounds
  yield one `inconclusive` diagnostic for the whole comparison.

Version `1.0.0` returns `newly-impossible-required-array` diagnostics sorted
by property with limits and distinct item, match and nonmatch counts. Enum
members are omitted. All results and diagnostics carry `model_inferred`.
This internal check neither establishes general schema compatibility nor runs
models, sandboxes or live integrations. The focused Vitest file
`packages/evidence/test/model-array-contains-unique-fit.test.ts` independently
enumerates small arrays with repetitions to check the comparison.
