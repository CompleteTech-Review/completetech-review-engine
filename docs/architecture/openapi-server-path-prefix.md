# Offline OpenAPI server path prefix comparator

`compareOpenApiServerPathPrefixes` compares caller-decoded OpenAPI 3.0.x or
3.1.x documents to detect when a retained HTTP operation loses one or more
literal server path prefixes. Operations match by exact path string and one of
the eight lowercase HTTP method keys, following
[openapi-operation-delta.md](openapi-operation-delta.md).

## Server precedence and comparison

For each operation, effective servers follow OpenAPI precedence:

1. Operation `servers` (replaces path and root)
2. Path item `servers` (replaces root)
3. Document root `servers`

An absent `servers` field inherits from the enclosing scope. An empty
`servers: []` array is treated as unsupported and yields `inconclusive`. For
each retained operation, the comparator compares the deduplicated sets of
literal path prefixes before and after. Reordering server entries, repeating
entries, adding new prefixes while keeping old ones, or changing a lower-precedence
`servers` list that is masked by an override produce no diagnostic. Restoring
an operation's original prefix via a higher-precedence override likewise produces
no diagnostic. Losing any prefix emits `server-path-prefix-lost` with sorted
`lostPrefixes` and `addedPrefixes` arrays even if another server remains
available.

## Supported subset and limits

- Only simple absolute lowercase `https://` URLs with lowercase DNS hostnames
  and optional non-default numeric ports (`1`–`65535`, excluding explicit `:443`
  and leading zeros) are accepted.
- Empty paths and single `/` both normalize to `/`. Non-root paths must contain
  only literal `[A-Za-z0-9._~-]` segments without trailing slashes, empty
  segments (`//`), dot segments (`.` or `..`), percent-encoding, queries,
  fragments, userinfo, backslashes, or whitespace.
- Template expressions (`{...}`) and server `variables` objects are unsupported.
- All effective servers for a retained operation across both documents must share
  a single unchanged origin. Origin changes and mixed origins return
  `inconclusive`.
- Full server URL strings (scheme, host, port) are never echoed in diagnostics;
  only normalized path prefixes are included.
- URLs are never fetched or resolved. References (`$ref`), unknown fields,
  malformed documents, and missing effective servers yield a single fixed
  `inconclusive` diagnostic.
- Oversized, cyclic, or non-JSON inputs throw `invalid or oversized input`, using
  the same traversal bounds as adjacent OpenAPI evidence helpers.
- Diagnostics are deterministic, sorted by path and HTTP method order, and cap
  evidence at `static_tool`.

This internal offline helper is not wired to shared exports, sandbox execution,
policy changes, CI, or live systems, and it makes no claim about runtime routing
or live API compatibility.
