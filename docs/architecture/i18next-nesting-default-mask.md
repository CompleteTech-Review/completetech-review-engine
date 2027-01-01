# i18next nesting default mask detection

`detectI18nextNestingDefaultMask` compares retained, caller-normalized i18next
nesting edges across `before` and `after` snapshots to detect when a resource
edit causes a nested lookup to exhaust its complete ordered fallback candidate
list and fall back to an explicit non-empty literal default.

## Input model

Each snapshot supplies:

- `inventoryComplete`: whether all relevant namespaces are represented in
  `namespaces`.
- `namespaces`: normalized `{ locale, namespace, keys, complete }` entries where
  keys are exact arrays of path segments.
- `edges`: normalized nesting edges carrying `from`, `target` (locale, namespace,
  and key path), optional `callId`, ordered unique `fallbackCandidates`
  (`{ locale, namespace }`), and `defaultValue` classified only as `'none'`,
  `'empty'`, or `'literal'`.

Translation text and literal default text are intentionally excluded from both
input and output so static findings never disclose translation content. Because
resolution checks key presence rather than text equality, a translated resource
whose value happens to match the default is still recorded as a resource hit.

## Classification and determinism

Only calls retained in both `before` and `after` (matched by call kind,
optional `callId`, `from`, and `target`) are evaluated. Findings are sorted
deterministically by call identity regardless of input array order:

- `masked-by-default`: previously resolved to a resource; now exhausts a
  complete candidate list and uses an explicit non-empty literal default.
- `empty-default-fallback`: previously resolved to a resource; now exhausts a
  complete candidate list and uses an empty default.
- `missing-no-default`: previously resolved to a resource; now exhausts a
  complete candidate list with no default.
- `resolved-resource`: resolves to a resource in `after`, including hits in a
  later fallback locale or after fallback reordering. Records both the previous
  (when resolved) and current winning candidate and candidate index.
- `already-default`: already exhausted candidates to a default in `before`.
- `unresolved-before`: already exhausted candidates with no default in `before`
  and still does not resolve in `after`.
- `inconclusive`: dynamic keys (`dynamic-key`) or lookups blocked by an
  incomplete namespace or snapshot inventory (`incomplete-inventory`).

Duplicate namespace declarations, duplicate key declarations, duplicate edge
identities within a snapshot, and duplicate fallback candidates within an edge
are rejected.

Results always carry `evidenceLevel: 'static_tool'` and
`validatorVersion: '1.0.0'`.

## Non-goals

This helper does not parse translation syntax, execute i18next, render UI text,
infer fallback policies, or perform general cycle detection. Callers remain
responsible for producing accurate normalized inventories, completeness flags,
and ordered fallback candidates.
