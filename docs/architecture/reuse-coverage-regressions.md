# Offline REUSE coverage regressions

`compareReuseFileCoverage` compares two caller-supplied snapshots using the existing
`evaluateReuseFileCoverage` helper. Both inventories and their `complete` flags are
explicit caller inputs. The comparison does not inspect a checkout or run REUSE.

Caller-verified rename mappings connect an exact old path in the before inventory
to an exact new path in the after inventory. A mapping is followed only when its
source and destination each occur once among mappings, both paths exist at their
respective inventory endpoints, and neither endpoint collides with an unchanged
path. Ambiguous mappings produce stable diagnostics and are ignored. Unmapped
paths are compared by exact case-sensitive path identity. A deleted path has no
after file and is not a coverage regression; an added path with a gap is reported
separately.

The result distinguishes `coverage-lost` (previously covered, now explicitly
uncovered), `newly-uncovered` (an added uncovered file), and `persistent-gap`
(uncovered in both snapshots). Missing observations in incomplete inventories and
non-static evidence are represented as `uncertain`; they do not assert loss.
A confirmed loss requires complete before and after inventories and `static_tool`
evidence in both results. New uncovered files also require complete inventories
and static evidence. The evidence level is capped at `static_tool` only when both
caller provenance inputs claim executed; this helper does not verify execution.

Inputs inherit the existing helper's path, array, and character limits. Rename
mappings are limited to 10,000. Output ordering and diagnostics are deterministic
under input reordering. This is an internal offline comparison only: it makes no
license compatibility judgment, legal conclusion, policy decision, export, tool
invocation, or CI claim. Callers remain responsible for scope, inventory quality,
rename verification, and provenance.
