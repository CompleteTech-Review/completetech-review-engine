# Import cycle source locations

`locateImportCycleSources` connects the witnesses produced by
`compareImportCycles` to a separately supplied inventory of caller-resolved
import sites for the head revision. This internal offline helper never parses
source code, resolves imports or aliases from filenames, recalculates cycle
detection, executes tools in a sandbox, or changes package exports.

## Supported inputs

`ImportCycleSourceLocationsInput` expects:

- `base` and `head`: complete normalized `ImportModule[]` graphs validated and
  compared directly by `compareImportCycles`.
- `headRevision`: bounded identifier for the `head` snapshot (1 to 128 chars,
  `[A-Za-z0-9_./:-]+`).
- `inventory`: a separately supplied object containing:
  - `revision`: bounded revision identifier for the inventory snapshot.
  - `records`: a dense array (at most 10,000 entries) of
    `{ importer, target, file, line, column? }` records where `importer`,
    `target`, and `file` are case-sensitive safe relative identifiers (up to
    512 chars, no empty, `.`, or `..` segments), `line` is a positive safe
    integer up to 1,000,000, and optional `column` is a positive safe integer
    up to 1,000,000.

Malformed, sparse, unsafe, or oversized inventory inputs throw the fixed error
`'invalid import cycle source location input'` without echoing caller data.
Malformed `base` or `head` graphs propagate `compareImportCycles`'s fixed
`'invalid normalized input'` error. Extra properties are ignored and never
copied into the output.

## Matching and gap semantics

- Cycles, `status`, `modules`, and `witness` order come verbatim from
  `compareImportCycles`.
- Each consecutive witness pair `(from, to)` produces one
  `ImportCycleWitnessEdge`, including self-cycle edges `(c, c)`.
- `addedSinceBase` is `true` only when `head` introduces the direct edge
  `(from, to)` that was absent in `base`.
- Sites are matched strictly by exact equality
  `record.importer === from && record.target === to`. Aliases must be resolved
  by the caller; `file` names are never used to infer module identities.
- All distinct matching sites are attached to the edge, deduplicated on
  `(file, line, column)` and sorted deterministically by `file`, `line`, then
  `column`.
- If `inventory.revision !== headRevision`, `inventoryStatus` is `'stale'`.
  Cycles are retained, no stale sites are attached, and every witness edge is
  marked `locationStatus: 'missing'` with `gapReason: 'stale_inventory'`.
- If `inventory.revision === headRevision` and a witness edge has no matching
  record, the cycle is retained and that edge is marked
  `locationStatus: 'missing'` with `gapReason: 'no_matching_site'`.
- `locationCoverage` reports `'complete'` when every witness edge is located
  (or there are no witness edges), `'partial'` when some edges are located, and
  `'missing'` when witness edges exist and none are located.

## Provenance and limits

Results preserve `validatorVersion` and cap `evidenceCeiling` at
`'static_tool'`. This helper does not authenticate revisions, extract imports
from source files, run a Tier 0 sandbox, verify pinned tool versions, or claim
tests, drills, or runtime checks ran. Package exports, sandbox execution,
manifest wiring, and live integration remain separate work for their owners.
