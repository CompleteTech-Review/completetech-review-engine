# Offline OpenAPI 3.1 request contains tightening

`compareOpenApiRequestContainsTightening` compares caller-decoded OpenAPI 3.1
documents for tighter `contains` match-count constraints on retained
`application/json` array request bodies. It is an internal, narrow comparator
and not a general JSON Schema validator or full compatibility verdict.
Unsupported, contradictory, or ambiguous structures return one fixed
`inconclusive` diagnostic and suppress partial findings. Invalid, cyclic,
non-JSON, or oversized graphs throw `invalid or oversized input`.

## Supported subset

Both documents must be OpenAPI `3.1.x` with `paths` and optional plain object
`info`. Operations match by exact path and lowercase HTTP method. Only inline
`application/json` request schemas with `type: 'array'` participate; other
media types and non-array schemas are skipped. OpenAPI `3.0.x` documents are
inconclusive.

Supported array keywords are `contains`, `minContains`, `maxContains`,
`minItems`, `maxItems`, `uniqueItems`, `items`, and basic annotations. The
`contains` matcher must be one unchanged primitive type (`string`, `number`,
`integer`, `boolean`, or `null`) with only annotation metadata allowed.
References, compositions, conditionals, complex matchers, non-primitive
matchers, and changed matcher types are inconclusive. When `items` is present,
it must be a simple primitive type schema leaving a feasible nonmatching
element (currently `items: { type: 'number' }` with
`contains: { type: 'integer' }`); same, subset, and disjoint intersections
are inconclusive.

## Interval semantics and evidence

When `contains` is absent, `minContains` and `maxContains` have no effect and
the effective match-count interval is `[0, min(maxItems, uniqueCap)]` where
`uniqueCap` is `1` for unique `null`, `2` for unique `boolean`, and unbounded
otherwise. When `contains` is present, `minContains` defaults to `1` and an
omitted `maxContains` is unbounded. An explicit `minContains: 0` with no
`maxContains` imposes no mandatory match.

Diagnostics are emitted only when a previously accepted array can violate the
new rule:

- `new-mandatory-contains`: `contains` is newly introduced with an effective
  minimum above `0`.
- `raised-min-contains`: an existing `contains` effective minimum increases.
- `reduced-max-contains`: the new effective maximum is finite and lower than
  the previous effective maximum.

Unrelated changes to `minItems`, `maxItems`, or `uniqueItems` do not emit
findings when the match-count interval does not tighten. Each diagnostic carries
exact `path`, `method`, `mediaType`, `matcherType`, `beforeInterval`,
`afterInterval`, and `static_tool` evidence. Output is deterministic (ordered by
path, method, then minimum before maximum) and capped at 200 diagnostics.

Inputs are bounded to 20,000 visited values, depth 12, 1,000 keys per object or
elements per array, and 512 UTF-16 units per string or key. No package exports,
external tools, network access, or publication surfaces are changed.
