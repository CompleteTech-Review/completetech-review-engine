# ModelGuard output disjoint contains capacity

`compareModelOutputDisjointContains` compares caller-decoded before and after
object schemas. It reports a `newly-impossible-disjoint-contains` diagnostic
when a retained array becomes impossible because two `allOf` branches on that
same array require more matches than its finite `maxItems` permits. The finding
includes the property path, summed required capacity and `model_inferred`
evidence. A condition already impossible in the before schema is not reported
again.

The supported subset uses the JSON Schema Draft 2019-09 and Draft 2020-12
dialect identifiers, an object with declared array properties, and an array
with an explicit nonnegative safe integer `maxItems`. Its `allOf` must have
exactly two branches. Each branch contains only `contains` with `type: string`
and a nonempty string `enum`, plus optional nonnegative safe integer
`minContains`. An omitted `minContains` is 1; an explicit zero contributes
nothing. Enum duplicates count once. Required minima are summed only when the
two enum domains are disjoint. An overlapping domain is left unreported because
the helper does not solve general schema satisfiability.

Malformed or unsupported schemas, missing bounds on an `allOf` array, invalid
limits, unsupported dialects, and unsafe sums return one `inconclusive`
diagnostic without partial findings. The decoded object graph is bounded to
20,000 visited values, depth 12, width 1,000, and 512 UTF-16 units per string or
key. Cyclic, non-JSON, or oversized graphs throw `invalid or oversized input`.

The check does not resolve references, interpret additional composition,
validate model output, invoke a model, or claim full JSON Schema
satisfiability. Inputs are caller-decoded, so duplicate object keys discarded
by the decoder cannot be detected. Focused offline verification uses
`packages/evidence/test/model-output-disjoint-contains.test.ts`.
