# Offline OpenAPI response link server prefix drift

`compareOpenApiResponseLinkServerDrift` compares caller decoded OpenAPI 3.0 and
3.1 documents. A retained link is keyed by source path and method, response
status, and link name. Its resolved target must stay the same before and after.
The helper reports when the effective server URL's resolved path prefix changes.
It is an internal evidence helper, not an API compatibility verdict.

## Supported subset

Inputs are plain JSON shaped objects with a `paths` object and the eight
lowercase HTTP methods. Servers can be declared at the document, path, operation,
or response link level. A link server takes precedence; otherwise the target
operation's server is used with operation, path, then document precedence. When
none is declared, the OpenAPI root server default is `/`. More than one effective
target server is ambiguous and makes the comparison inconclusive.

Server URLs support a constrained HTTPS form with a DNS host, optional
non-default port, and literal path segments. `{variable}` substitutions use
only inline `variables[name].default` values supplied by the caller. If an
`enum` is provided, it must contain that default. Unresolved substitutions,
unsafe or unsupported URL forms, or different origins make the comparison
inconclusive. Query strings, fragments, credentials, percent escapes, and
network resolution are not supported. The helper never fetches URLs or evaluates
expressions.

## Evidence and bounds

Diagnostics include source coordinates, response status, link key, unchanged
target, and the before/after prefixes, with `evidenceLevel: 'static_tool'`.
Server origins and full URLs are not emitted. Added or removed links and links
whose target changed are not compared for prefix drift. Results are sorted
deterministically. A changed prefix is structural evidence only; it does not
prove runtime routing, reachability, or client behavior.

Both decoded inputs are bounded to 20,000 visited values, depth 12, 1,000 keys
per object or array entries, and 512 UTF-16 units per string or key. Malformed
or unsupported relevant structures return one `inconclusive` diagnostic.
Cyclic, non-JSON, sparse, or oversized input throws the fixed error
`invalid or oversized input`. Callers remain responsible for duplicate JSON
keys discarded by their parser and for associating inputs with the right
revisions.
