# Offline OpenAPI query array item domains

`compareOpenApiQueryArrayItems` is an internal, offline comparator for retained
inline query array parameters. It identifies when the accepted domain of an
array item becomes narrower while effective query serialization remains the
same. Findings carry `static_tool` evidence; this is a ceiling for normalized
offline evidence, not a claim that a sandbox tool ran.

The supported documents are decoded OpenAPI 3.0 or 3.1 objects with `paths`.
Path and operation parameter declarations use the same identity rules as
OpenAPI: operation declarations replace path declarations with a matching
`(name, in)` pair. Query names are case-sensitive. Duplicate declarations at
one level, references, malformed array item contracts and unsupported document
shapes return a fixed `inconclusive` result. Inputs are bounded to 20,000
visited values, depth 12, 1,000 keys or array entries per container, and 512
UTF-16 units per string or key; invalid, cyclic or oversized graphs throw
`invalid or oversized input`.

Only inline `type: array` schemas with primitive item types (`string`,
`number`, `integer`, or `boolean`) are compared. Optional scalar `enum` arrays
must be nonempty, unique and type-compatible. Enum identity preserves JSON
type, so numeric `1` and string `"1"` differ. Enum ordering has no meaning.
`integer` is a subset of `number`; the reverse is a widening. A removed enum
subset is reported as `removedDomain` with the primitive type and removed
values. A broader primitive domain narrowed to a different primitive type
reports the prior type with `enumValues: null` as the domain no longer
accepted.

The effective style and explode settings must match on both sides. Supported
styles are `form`, `spaceDelimited` and `pipeDelimited`; defaults follow
OpenAPI, and `explode: true` for the latter two is unsupported. Style changes,
parameter additions or removals, operation additions or removals, non-array
parameters, and any request body schemas are outside this comparison. Findings
are sorted by operation and parameter identity and include path, method,
parameter, removed domain and `static_tool` evidence.

The helper does not resolve references, execute Spectral or OpenAPI diff, access
the network, or integrate with the sandbox, manifest, CI, UI or live systems.
Callers must provide complete trusted decoded documents, detect duplicate JSON
keys lost by parsing, and bind inputs to the intended revisions. Sandbox
integration and pinned tool execution remain unverified and require the
respective integration owners.
