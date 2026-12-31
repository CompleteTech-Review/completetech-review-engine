# Offline Helm downwardAPI volume path evidence

`checkHelmDownwardVolumePaths` examines caller supplied decoded Helm render
documents for path collisions among explicit `downwardAPI.items` in one pod
volume. It handles direct `downwardAPI` volumes and every downwardAPI block in a
`projected.sources` list. Paths are checked only after POSIX relative path
normalization: repeated separators and `.` segments collapse; absolute paths,
`..` segments, backslashes, control characters, empty results and oversized
paths are invalid.

## Findings and boundaries

- `duplicate-path` attributes both item positions when normalized paths match.
- `file-directory-prefix` attributes the parent file item and each descendant
  item. Distinct children sharing a directory do not conflict.
- Pair findings identify workload identity and render source, volume name and
  index, and source/item indexes. They do not return projected path strings,
  downwardAPI field selectors or field contents.
- A direct downwardAPI volume uses source index zero. For projected volumes,
  source indexes refer to positions in `projected.sources`, including gaps for
  other source kinds.
- Invalid item paths and unresolved workload identities, volume names, volume
  lists or downwardAPI source blocks produce diagnostics. Source diagnostics
  include the volume index when the list is available; malformed volume lists
  use a null index. Invalid paths are skipped; unresolved blocks are not guessed.
- Incomplete or failed render inventories produce no findings and one
  `render-unavailable` diagnostic.

## Input limits

The caller supplies a single chart identity, render revision and completeness
state, with at most 10,000 templates and 10,000 documents total. Template paths
use the repository-relative render inventory format. Each workload has at most
512 volumes; each projected volume has at most 512 sources; each downwardAPI
block has at most 500 items, with 50,000 items total. The checker returns at
most 10,000 pair findings or 10,000 diagnostics and rejects inputs that exceed
these limits. Item paths are limited to 512 characters before normalization.

## Evidence ceiling

Results are deterministic `static_tool` evidence for the provided normalized
documents. The helper does not execute Helm, authenticate chart or render
identity, confirm that a render completed beyond the caller's completeness
claim, inspect a live filesystem, or prove Kubernetes mount behavior. It checks
only explicit downwardAPI items; ConfigMap key comparisons and runtime
filesystem state are outside scope.
