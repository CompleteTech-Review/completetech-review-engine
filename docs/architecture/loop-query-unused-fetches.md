# Loop query unused fetches

`compareLoopQueryUnusedFetches` is an internal, offline PerfLens helper in
`@ctr/evidence`. It compares caller-supplied loop query sites in two complete
snapshots. A match requires the same `functionIdentity`, `siteIdentity` and
`queryIdentity`. A function can move or change its display name. Added, removed
and replaced queries are skipped.

## What counts as unused

Each site lists its explicit `selectedColumns`. The caller gives each projected
slot a stable `columnIdentity` and resolves all consumer `reads` to those
identities. An optional `alias` is display metadata. Renaming an alias leaves
the identity unchanged. Two slots for the same source field need distinct
identities if consumers can read them separately.

For each revision the helper subtracts the union of all consumer reads from the
selection. It reports only identities in the current unused set that were absent
from the prior unused set. This includes a newly added unread column and a
retained column whose last reader disappeared. For example, if rendering stops
reading a field but logging still reads it, the field contributes no waste.

- Set snapshot `complete` to false for a partial site or projection inventory.
  Either partial snapshot makes the whole comparison inconclusive.
- Set `consumersComplete` to false for an incomplete consumer inventory. Set a
  consumer's `complete` to false for unresolved dynamic reads. Either condition
  in either revision makes that matched site inconclusive. Other matched sites
  still contribute diagnostics. A confirmed empty consumer list reads nothing.

## Counts and limits

`projectedRows` is the total row count across loop iterations at the site.
Zero current rows produce no waste finding. Otherwise, `redundantCells` equals
current rows times the number of newly unused columns. Each such column's
`estimatedBytes` equals current rows times its current `widthBytes`. A missing
or null width makes that column's estimate and the site total null. Other
known estimates remain available. A supplied zero width counts as zero bytes.

The helper validates both snapshots. Each allows 10,000 sites, 1 to 1,000
selected columns and up to 1,000 consumers per site, with at most 100,000
columns, consumers and read entries combined across the snapshot. Duplicate
function/site pairs, conflicting names for one function, duplicate column or
consumer identities within a site, duplicate reads within a consumer and reads
outside the selection are rejected. Identities and function names are bounded
to 512 characters, aliases to 256 and relative file paths to 1,024. Source lines
must be positive safe integers. Counts, widths, products and sums must be
non-negative safe integers. Diagnostics are ordered by the length-prefixed
function/site key and columns by identity.

Every result and diagnostic is `model_inferred`. The helper relies on the
caller for identity stability, complete read coverage, row counts and widths.
It neither parses nor executes SQL and makes no claim about observed traffic,
latency, load tests or sandbox execution.
