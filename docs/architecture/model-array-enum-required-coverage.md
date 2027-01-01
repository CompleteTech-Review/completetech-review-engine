# ModelGuard array enum required coverage

`compareModelArrayEnumRequiredCoverage` compares caller decoded object schemas
and reports retained array properties that become impossible because the minimum
number of distinct enum items needed to satisfy every `contains` clause exceeds
`maxItems`. Each supported `contains` clause requires one match; a single enum
item can satisfy any number of clauses whose enum subsets contain it. The
minimum is computed as a bounded set cover search, so pairwise overlaps do not
imply that one shared witness exists.

The supported subset has object `properties` whose values are arrays with a
finite nonnegative `maxItems`, an explicit scalar item `enum`, and a nonempty
list of `contains` schemas with explicit nonempty scalar `enum` subsets.
`minContains` may be omitted or equal one. Scalars are strings, finite numbers,
booleans, and null. JSON number identity is shared by integer and number; other
JSON scalar types remain distinct. Values in a contains enum that are not in the
item enum cannot witness that clause. When a clause has no legal witness, the
diagnostic uses `minimumDistinctItems: null` because no finite witness count
exists.

Inputs are bounded to 20,000 visited values, depth 12, 1,000 object keys or
array elements, and 512 UTF-16 units per string or key. Item enum size is capped
at 32, contains clauses at 12, and set-cover search at 50,000 steps. Unsupported
schemas or search exhaustion return one inconclusive result with no partial
diagnostics. Malformed, cyclic, non-JSON, or oversized input throws
`invalid or oversized input`.

Diagnostics are sorted by property name and labeled `model_inferred`. This is a
narrow capacity check, not full JSON Schema validation: it does not generate
model output, resolve references, process compositions, or change runtime or
public exports. Focused offline verification uses
`packages/evidence/test/model-array-enum-required-coverage.test.ts`.
