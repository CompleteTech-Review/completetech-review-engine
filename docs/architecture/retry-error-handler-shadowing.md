# Retry error handler shadowing

`compareRetryErrorHandlerShadowing` compares two caller-normalized snapshots
without executing application retry code. Each operation names the required
`finite-code-set-first-match` matching mode, a complete finite error-code domain,
and handlers in evaluation order. A handler matches its listed codes or, when
marked `default`, every remaining code. The first match wins.

The comparison records which handler wins for each code. If a handler selected
before loses some or all of its codes, the result identifies it as partially or
fully shadowed and lists the distinct earlier handlers that consume those codes.
Effective retry versus terminal changes are emitted per code separately from
effective handler changes that retain the same outcome. Reordering overlapping
rules that leaves selection unchanged produces no diagnostic. Operations are
compared independently, so identical handler IDs in distinct operations do not
interact.

Both snapshots and every operation must be explicitly complete, use the same
domain and operation identities, and contain stable unique handler IDs. Sources
must point to the corresponding repository revision. Missing domains, unsupported
matching modes, duplicate identities, or malformed normalized records are
rejected. Input and diagnostic counts are bounded and traversal order is
deterministic. Source output contains only repository, revision, path, and line.

This `static_tool` evidence is limited to the finite code sets supplied by the
caller. It does not parse regular expressions, language-specific catch syntax,
or runtime behavior. The caller remains responsible for establishing that the
observations and source references are complete and bound to the reviewed
revisions.
