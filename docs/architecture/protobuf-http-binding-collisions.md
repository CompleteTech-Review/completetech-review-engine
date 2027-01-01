# Offline protobuf HTTP binding collisions

`diffProtobufHttpBindingCollisions` compares caller-decoded `google.api.http`
bindings across all services and methods in `before` and `after` inventories to
detect newly conflicting HTTP verb and route assignments between distinct RPC
identities (`fullName`, `methodName`). It reuses the primary and additional
binding shapes from `protobuf-rpc-http-binding-loss.ts` and remains internal to
`@ctr/evidence` (package exports and runtime wiring are unchanged).

## Route normalization subset

For a bounded subset of templates, each path segment after the leading `/` is
normalized:

- **Simple single-segment field placeholders** matching
  `/{[A-Za-z_][A-Za-z0-9_]*(?:\.[A-Za-z_][A-Za-z0-9_]*)*}/` normalize to `{}`.
  Renamed placeholders (such as `{id}` vs `{item_id}`) therefore share a route.
- **Literal segments** matching `/^[A-Za-z0-9._-]*$/` are preserved verbatim,
  including case and empty segments (so trailing slashes and double slashes keep
  their path boundaries distinct).
- **HTTP verbs** must match `/^[A-Z][A-Z0-9-]{0,15}$/` and are preserved verbatim.

Templates outside this subset are never guessed or normalized. Bindings with
custom verbs (`:`), wildcard or field-constrained templates (`*` or `=`), or
other unsupported segment syntax (such as partial-segment placeholders) emit
`unsupported-binding-template` and mark the result `inconclusive`.

## Collision semantics

- Only pairs of **distinct RPC identities** sharing the same normalized
  `(verb, normalizedPath)` are considered collisions. Renamed placeholder
  duplicates on the same RPC do not collide with each other.
- Both `primary` and `additional` bindings participate equally. When an RPC
  has multiple bindings normalizing to the same route, one deterministic
  representative binding (`primary` before `additional`, then lexical path,
  body, source file, and line) is kept per `(rpc, route)`.
- Pairs already colliding on the same normalized route in `before` are treated
  as pre-existing and suppressed. Newly introduced pairs are emitted as
  `http-binding-collision` with both source references when provided.
- Incomplete or unknown inventories mark the result `inconclusive`. When
  `before.status !== 'complete'`, collision diagnostics are suppressed because
  a collision observed in `after` cannot be proven new. When `before` contains
  an incomplete service, collisions involving that service are likewise
  suppressed.

## Input bounds

- Service and method identities are validated by `diffProtobufRpcs`.
- Per inventory: at most `10,000` bindings.
- Per method: at most `1,000` additional bindings, and no duplicate exact
  `(verb, path)` pairs.
- Per binding: path length `2..2048` starting with `/`, no `?`, `#`, or control
  characters, at most `64` path segments, body selector length `<= 256`, and
  bounded relative `source.file` (`1..512` chars) with positive safe-integer
  `source.line`.
- Output: at most `10,000` new collision diagnostics; exceeding the limit marks
  the result `inconclusive` with `collision-limit-exceeded`.

## Evidence limitations

- All diagnostics carry `evidenceLevel: 'static_tool'`.
- This module does not decode protobuf descriptors, run external tools, generate
  clients, or establish actual HTTP gateway or proxy routing behavior (such as
  precedence rules, trailing-slash normalization, or case-insensitive routing).
- Callers remain responsible for authenticated extraction and binding both
  inventories to the intended revisions.
