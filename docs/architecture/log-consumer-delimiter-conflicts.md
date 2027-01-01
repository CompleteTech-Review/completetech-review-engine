# Structured log consumer delimiter conflicts

`compareLogConsumerDelimiterConflicts` checks whether a consumer's composite
key contract can produce the same joined key for two distinct allowed tuples of
structured log field values. It compares a `before` snapshot and an `after`
snapshot so newly introduced collisions remain distinct from pre-existing
ambiguity.

Each consumer contract declares:

- an explicit ordered list of fields (`fields`),
- a non-empty literal separator (`separator`),
- a bounded enumerated domain of distinct allowed string values per field
  (`values`, where empty string `""` is allowed), and
- the declared encoding (`unescaped-join`, `escaped-join`, or `unknown`).

For `unescaped-join` contracts whose Cartesian product fits within the bound,
tuples are enumerated deterministically in lexicographic order of option index
vectors. When two distinct tuples produce the same joined key, the witness
reports both tuples using zero-based `fieldIndex` and `optionIndex` pairs only.
Field values and joined keys are never copied into diagnostics or results.

Comparison semantics:

- `collision-introduced`: the current `unescaped-join` contract collides, and
  the prior contract was absent, `escaped-join`, or collision-free.
- `collision-existing`: both prior and current `unescaped-join` contracts
  collide.
- `escaped-join`: skipped by unescaped-join collision detection. This does not
  verify that the consumer's escaping or unescaping logic is bug-free.
- `unknown`: marked `inconclusive` (`unknown-encoding` for current, or
  `unknown-prior-encoding` when the current contract collides and the prior
  encoding is unknown).
- Incomplete snapshots or contracts exceeding the product-size bound return
  `inconclusive` (`product-size-limit` or `prior-product-size-limit`).

Bounds:

- 1,000 consumers per snapshot
- 32 ordered fields per consumer contract
- 64 distinct enumerated values per field (each at most 256 characters)
- 16-character maximum literal separator (minimum 1 character)
- 4,096 maximum Cartesian product size per contract
- 20,000 diagnostics maximum

Evidence limits:

- Evidence ceiling is `static_tool`.
- The helper is internal to `@ctr/evidence` and not exported from
  `packages/evidence/src/index.ts`.
- It does not sample runtime logs, inspect live traffic, or assume that a
  statically possible collision occurred in production.
- Results are derived solely from caller-supplied contract declarations.
