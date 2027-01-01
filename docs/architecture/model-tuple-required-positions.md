# Model tuple required positions

`compareModelTupleRequiredPositions` is an internal, pure, offline comparison for
caller supplied Draft 2020-12 array schemas. Each snapshot pairs one root tuple
schema with one stable caller supplied identity per `prefixItems` entry. The
identities, rather than array indices, match positions across revisions, so
reordering is handled without pairing unrelated named positions.

A prefix position is guaranteed only when `minItems` is present and reaches its
index plus one. A prefix definition on its own makes no position required. A
missing minimum therefore means no guaranteed positions; a minimum above the
prefix length is allowed and guarantees every explicitly named prefix position.
The comparator reports only positions guaranteed before that cease to be
guaranteed: a reduced minimum, an absent minimum, or removal of the position
definition. A newly added optional tail does not change existing guarantees.
Diagnostic paths identify the position's schema index after the change where it
remains defined, and the before index where its definition was removed. No
sample values are retained or reported.

The supported subset is a root schema with the exact Draft 2020-12 dialect,
`type: array`, an explicit `prefixItems` array, optional nonnegative integer
`minItems` and `maxItems`, and optional boolean or simple primitive `items`.
Prefix entries and schema-valued `items` must be simple primitive schemas.
Position IDs must be unique, nonempty strings, one per prefix entry. Invalid
input, unsupported keywords (including references and composition), malformed
IDs, and impossible `minItems`/`maxItems` ranges return a single
`model_inferred` inconclusive diagnostic. Traversal width and identity length
are bounded, and completed diagnostics sort deterministically.

This helper does not validate schema semantics outside that subset, establish
that caller supplied position identities are correct, compare nested tuples,
interpret sample outputs, call a model, or prove runtime behavior. It remains
unexported and is not connected to runtime evidence or shared evidence ceilings.
