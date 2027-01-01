# ModelGuard exclusive enum branches

`compareModelExclusiveEnumBranches` is an internal, bounded, offline check that
compares two normalized `oneOf` output schemas and identifies regressions where
a previously selectable scalar literal becomes impossible because it matches
more than one `oneOf` branch.

The accepted subset covers only a root object containing `oneOf` with at least
one branch. Each branch must be a plain object with an explicit scalar `type`
(`string`, `number`, `integer`, `boolean`, or `null`) and either a non-empty
`enum` array or a `const` value matching that type. Nested or unsupported
constraints (such as `anyOf`, `allOf`, `properties`, `pattern`, missing `type`,
or mixed `enum` and `const`) return a single `inconclusive` diagnostic without
partial findings.

Matching uses JSON Schema scalar semantics: `null`, booleans, strings, and
numbers are distinct types, while `integer` and `number` share numeric equality
(with `-0` normalized to `0`). Duplicate literals within a single branch's
`enum` count once for that branch and do not create a cross-branch overlap.
Reordering alternatives does not change match counts.

Across revisions, the check compares per-literal match counts and reports:

- `excluded-by-overlap`: previously matched 1 branch, now matches more than 1.
- `removed`: previously matched 1 branch, now matches 0.
- `newly-admitted`: previously matched 0 or more than 1 branches, now matches 1.

Diagnostics report zero-based branch indices, match counts, and RFC 6901 JSON
pointers (`basePointers`, `headPointers`) into the source schemas. They never
include literal values or sample model responses.

Results cover only this finite scalar subset and cap work at 20,000 visited
nodes, depth 12, width 1,000, 512 UTF-16 units per string or key, 128 branches,
256 literals per branch, and 1,000 total literals per schema revision. Evidence
is capped at `model_inferred`; there is no general JSON Schema engine or
provider integration.

Focused offline verification uses
`packages/evidence/test/model-exclusive-enum-branches.test.ts`.
