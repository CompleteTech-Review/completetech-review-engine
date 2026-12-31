# RaceWatch lock-protected snapshot consistency check

`compareLockProtectedSnapshotConsistency` is an internal, offline Tier 0 helper
for RaceWatch. It compares caller-normalized composite reads before and after
for a single actor and control-flow path. It does not parse source code, contact
external tools, run a race detector, or establish that a race occurred.

## Input contract

- `groups`: caller-declared consistency groups (`groupId` with at least two
  distinct `fieldIds`). Undeclared groups or fields are rejected.
- `before` / `after`: snapshot inventories with a `complete` flag and ordered
  read sites. Each read site supplies a stable `siteId`, `groupId`, `fieldId`,
  `actorId`, `pathId`, strict `order`, `heldLocks`, `lockSetComplete`, and a
  relative source `location`.
- `heldLocks`: per-site `{ lockId, acquisitionId }` pairs identifying one
  uninterrupted acquisition interval. Releasing and reacquiring the same
  `lockId` must use a distinct `acquisitionId`.

Inputs are validated and bounded (200 groups, 64 fields per group, 100 read
sites per group, 2,000 read sites per snapshot, 64 locks per site, IDs up to
256 characters, relative slash-separated paths up to 1,024 characters). Invalid
or conflicting inputs throw `NormalizationError('invalid_input')`.

## Comparison semantics

- Reads are grouped strictly by `(groupId, actorId, pathId)`. Independent
  groups, different actors, and separate branches are never joined.
- A finding is emitted only when a matched sequence of at least two read sites
  shares at least one uninterrupted `(lockId, acquisitionId)` pair in `before`
  and shares none in `after`, including when each field remains individually
  protected.
- When `after` still shares the same `lockId` across every site via different
  `acquisitionId` values, the finding reason is `lock-release-and-reacquire`;
  otherwise it is `lost-shared-acquisition`.
- Nested locks remain clean when at least one outer shared acquisition stays
  intact across all sites in the sequence.
- Incomplete snapshots, incomplete per-site lock inventories, changed site sets,
  and changed site-to-field assignments are reported as `inconclusive` rather
  than silent passes or findings.

## Output and attribution

Results are deterministic, recursively frozen, bounded to 200 findings and 200
inconclusive entries (with `truncated: true` and `output-truncated` when
capped), and carry `evidenceLevel: 'model_inferred'`. Witness sites preserve
source locations and lock acquisition lists as supplied. No package exports,
external tool invocations, or publication behavior are changed.
