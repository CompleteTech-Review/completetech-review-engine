# ModelGuard required tuple tail uniqueness

`compareModelTupleTailUniqueness` is an internal offline helper that builds on
`model-output-tuple-unique-conflicts`. It compares caller-decoded object schemas
for required unique arrays whose finite `prefixItems` remain satisfiable on
their own, yet whose required trailing positions (governed by `items`) can no
longer be assigned distinct scalar values jointly with the prefix.

A bounded bipartite matching check evaluates the prefix slots first. When the
prefix is already unsatisfiable, no tail diagnostic is emitted so prefix
conflicts remain distinct. When the prefix is satisfiable and
`minItems > prefixItems.length`, the helper extends the bipartite graph with
`tailRequired = minItems - prefixItems.length` slots sharing the explicit finite
`items` enum domain. Augmenting paths allow alternative prefix assignments to
free shared values for the tail. A Hall-deficient subset across the combined
prefix and tail positions is returned as `positions` (zero-based, ascending).

## Supported subset

- Top-level plain objects with keys from `type`, `properties`, and optional
  `required`.
- Property names and `required` entries must match
  `/^[A-Za-z0-9_][A-Za-z0-9_.:-]{0,127}$/`, with unique `required` entries that
  exist in `properties`.
- Each property is a plain object with `type: 'array'`, nonempty `prefixItems`,
  explicit finite `items`, safe integer `minItems >= 0`, and boolean
  `uniqueItems`.
- Each prefix slot and the `items` slot has a primitive `type` (or nonempty
  unique union of primitive types: `string`, `number`, `integer`, `boolean`,
  `null`) and a nonempty explicit `enum` of unique primitive values.
- Enum identity follows JSON values: strings, booleans, null, and numbers are
  distinct by JSON type; `integer` and `number` share numeric identity; `-0`
  and `0` canonicalize to `number:0`. Duplicate enum identities in any slot are
  rejected.

## Input and output limits

- Decoded graph: at most 20,000 visited nodes, depth 12, width 1,000 keys or
  array entries, and 512 UTF-16 code units per string or key.
- `prefixItems`: 1 to 64 slots.
- Required tail slots (`minItems - prefixItems.length`): at most 64.
- Each slot `enum`: 1 to 64 primitive members.
- Output diagnostics: at most 128 findings; exceeding the cap returns
  `inconclusive`.
- Cyclic, sparse, non-plain, getter-bearing, non-JSON, unbounded (`items`
  missing or without `enum`), or unsupported-keyword inputs return a single
  `inconclusive` diagnostic without echoing enum values or model content.

## Evidence and scope

Results use validator version `1.0.0`, are sorted deterministically by
property name and position index, and cap evidence at `model_inferred`. A
diagnostic is emitted only when the candidate has a newly impossible required
tail and the baseline property was present and not already tail-impossible.
This offline check does not call a model, run runtime tests, or claim full JSON
Schema satisfiability. It is not exported from the package entry point.

Focused verification uses
`packages/evidence/test/model-tuple-tail-uniqueness.test.ts`.
