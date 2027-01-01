# Log consumer case-fold collisions

`compareLogConsumerCaseFoldCollisions` detects newly ambiguous nested structured
log fields for consumers that explicitly declare `keyMatching: 'ascii-case-insensitive'`.
It stays internal to `@ctr/evidence` and is not re-exported from the package
entrypoint.

## Behavior

- Accepts two `StructuredLogNestedInventory` inputs (`before` and `after`) and
  caller-supplied consumers with `id`, `schemaVersion`, `keyMatching` (`'exact'`
  or `'ascii-case-insensitive'`), and segmented `{ event, path }` subscriptions.
- Leaves exact-match consumers unaffected; it never assumes case folding for
  every consumer.
- Compares sibling keys at each path segment using ASCII case folding (`A`-`Z`
  mapped to `a`-`z` only).
- Emits `newly-ambiguous-field` when a subscribed path encounters two or more
  sibling keys that fold to the same key in `after` without already colliding at
  that segment in `before`. Collisions on a parent object are reported at the
  shallowest colliding `collisionPath`, and traversal stops rather than guessing
  which branch to enter.
- Leaves single consistent renames (one spelling in `after`) and already
  ambiguous fields unflagged.
- Evaluates each event independently so duplicate collisions across separate
  events produce separate diagnostics.
- Keeps paths segmented as string arrays so dots inside a key (such as
  `payload.user`) remain literal and distinct from nested segments
  (`['payload', 'user']`).
- Sorts diagnostics deterministically and reports schema locations and
  identifiers only (`consumerId`, `schemaVersion`, `event`, `path`,
  `collisionPath`, `spellings`).

## Input bounds

- Up to `1,000` events, `10,000` fields, and depth `8` per inventory.
- Up to `1,000` consumers and `10,000` total subscriptions.
- Up to `20,000` diagnostics.
- Versions match `/^[A-Za-z0-9_][A-Za-z0-9_.-]{0,127}$/`.
- Event names, field names, path segments, and consumer identifiers match
  `/^[A-Za-z_][A-Za-z0-9_.-]{0,127}$/`.
- Plain objects only; duplicate event names, duplicate sibling field names,
  duplicate `(event, path)` subscriptions per consumer, and invalid
  `keyMatching` values throw `Error('invalid input')`.

## Evidence limitations

- If either inventory has `complete: false`, the result is `inconclusive` with
  a single `{ code: 'inconclusive' }` diagnostic.
- The module inspects caller-supplied static schema declarations only. It never
  reads log payloads, executes tools, or infers consumer matching behavior.
- Its `evidenceCeiling` is `static_tool`.
