# Loop query key revisit distance

`compareLoopQueryKeyRevisitDistance` compares finite ordered key traces at
retained loop read sites between two caller-normalized snapshots. It follows
`loop-read-deduplication` identities (`loopIdentity`, `siteIdentity`,
`loopName`, `file`, `line`, `keyIdentity`, and `queryIdentity`) and adds
explicit `cacheScope`, bounded LRU `capacity`, event `order`, and finite
`events` trace fields.

For each retained site with matching `keyIdentity`, `queryIdentity`, and
non-null `cacheScope`, the comparator simulates an exact bounded LRU reuse
window independently for `before` and `after`:

- The first read of a key in an invalidation epoch is counted as a
  **compulsory miss**.
- A subsequent read of the same key in the same epoch measures reuse distance as
  the count of **distinct intervening keys** accessed since its previous read
  in that epoch. Repeated intervening keys contribute only once.
- When `distinctInterveningKeys < capacity`, the read is a **hit**.
- When `distinctInterveningKeys >= capacity`, the read is a **capacity miss**
  and records an iteration witness (`previousIteration`, `revisitIteration`, and
  `distinctInterveningKeys`).
- An `invalidate` event clears the epoch state and increments `invalidations`,
  so the next read of a previously seen key is counted as a compulsory miss
  rather than a capacity miss.

When `after.capacityMisses > before.capacityMisses`, a deterministic
`lru-reuse-lost` diagnostic is emitted with summary counts and up to 64
iteration witnesses. Raw key tokens are used solely for equality inside the
simulation and are never emitted in diagnostics or error messages.

Separate cache scopes, changed key identities, and changed query identities are
not paired. Incomplete snapshots or retained matching sites with `null` cache
scope, `null` capacity, `unknown` order, or `null` event traces return
`inconclusive`.

Inventories are bounded to 10,000 sites and 4,096 events per site. Identities
and key tokens are bounded text without control characters, paths are
validated, lines are positive safe integers, iterations are non-decreasing
non-negative safe integers, and duplicate sites or contradictory loop names are
rejected. Output ordering is deterministic by `loopIdentity` and `siteIdentity`.

Every result is `model_inferred`. This offline comparator does not assume
caching exists, inspect or execute code, validate cache consistency, or infer
wall-clock performance.
