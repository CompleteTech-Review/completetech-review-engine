# Offline cache invalidation order comparison

`compareCacheInvalidationOrderGap({ base, head })` checks whether a read can
repopulate a key with an older result after invalidation. The helper is internal
to `@ctr/evidence`. Every observation carries `model_inferred` evidence.

For example, a read starts at tick 10 and returns version 1. An update commits
version 2 at tick 20 and invalidates the key at tick 30. A store at tick 25
precedes eviction. Moving that store to tick 40 introduces a stale fill. If a
version check explicitly discards the result at tick 40, the comparison records
the discard separately.

## Normalized operations

Supply two complete arrays of up to 1,000 operations each. Use stable, non-secret
identifiers for `environment`, `resource`, `key`, `generation` and `id`. Each
matches `^[A-Za-z0-9][A-Za-z0-9_.:-]*$` and has at most 128 characters.
The first four fields define a scope. Each operation ID must be unique within
its kind and scope per revision.

| Kind     | Points                 | Meaning of `version`       | Additional field                                                 |
| -------- | ---------------------- | -------------------------- | ---------------------------------------------------------------- |
| `read`   | `start`, `fill`        | Version of returned result | `outcome` is `stored`, `discarded-by-version-check` or `unknown` |
| `update` | `commit`, `invalidate` | New source version         | None                                                             |

A read binds the start to its own attempted fill. An update binds the source
commit to its own invalidation. Each point has shape
`{ at, tie?, source: { file, line? } }`. Use `null` for an unavailable point or
version. Versions, logical timestamps (`at`) and optional tie positions are
nonnegative safe integers. Larger versions must mean newer data in this scope.
The source file must be nonblank and at most 1,024 characters. A supplied line
must be a positive safe integer. Malformed values, duplicate IDs, oversized
arrays and unexpected fields throw `invalid normalized cache invalidation order gap input`.

## Comparison

Within each scope, compare every read with every update independently. Require
both `read.version < update.version` and the strict order
`start < commit < invalidate < fill`. The caller supplies a common logical order
within the scope and revision. Equal timestamps require distinct explicit
`tie` positions on both points. Array order, IDs and source lines cannot resolve
a tie. A later fresh read or another invalidation cannot erase a witness.

Match pairs across revisions by scope, read ID and update ID. A missing pair in
the complete base inventory counts as absent. Moving source locations or changing
timestamps while preserving the same witness creates no new observation.

- `introduced-stale-fill` identifies a newly ordered stale store, including a
  change from a version discard to a store.
- `discarded-by-version-check` identifies a newly ordered discard of the old result.
  It requires that explicit outcome. It makes no claim about other writes.
- `head-incomplete` marks a candidate with missing order, version or outcome
  evidence. `base-incomplete` withholds a claim of novelty when the matching
  base pair is inconclusive. A known reversed edge or equal or newer result
  rules out the candidate.

Observations sort by environment, resource, key, generation, read ID and update
ID. They include versions, outcome and available role-labeled sources in chain
order, with matching prior evidence under `base`. The first 1,000 observations
per code are retained. `counts` includes all matching pairs before this cap.

## Limits

Callers must bind the revisions, identities, versions, order and source
coordinates. Use opaque key labels and omit cache contents. Incomplete
inventories, incomparable clocks, branching versions and implicit links between
operations are unsupported. The helper cannot infer cache semantics, version
guards, retry behavior, visibility across replicas or actual traffic. It neither
runs tools nor verifies a stale read in production. It changes no shared export,
specialist manifest, policy or UI. See the [ScaleArchitect review contract](scale-architect-review.md)
and [cache refresh window](cache-refresh-window.md).
