# Import agreement cycle witness

`compareImportAgreementCycles` joins offline extractor agreement (`compareImportExtractorAgreement`)
with directed cycle comparison (`compareImportCycles`) so ArchGuard can determine which newly
introduced import cycles both dependency-cruiser and Madge support with a concrete closed path.

The helper is internal and offline. It is not exported from `@ctr/evidence`, does not execute
either tool, and caps all results at `static_tool`.

## Normalization and scope validation

For each revision (`base` and `head`), the helper validates the caller-supplied full Git revision
and repository-relative file scope through `compareImportExtractorAgreement`, which normalizes the
decoded payloads with `normalizeDependencyCruiserInventory` and `normalizeMadgeImportGraph`.
Base and head are validated independently, so modules may be added or removed between revisions
while each revision still enforces a common file scope across both extractors.

## Intersection graph and witness semantics

When both revisions are available, the helper builds the directed edge intersection over each
revision's sorted file scope and runs `compareImportCycles` on that intersection graph:

- `newCycles` contains only new strongly connected components present in the directed edge
  intersection, each paired with a concrete closed witness path whose every edge appears in both
  extractors at `head`.
- `existingCycles` contains cycles in the intersection already present at `base`.
- `extractorOnlyNewCycles` reports new cycle components seen by a single extractor that are not
  covered by a jointly supported component in `newCycles`, ordered deterministically by component
  membership and extractor name.

Matching component membership alone never implies agreement: if dependency-cruiser and Madge form
the same strongly connected component using disjoint directed edges, or if one extractor omits a
closing edge, the intersection contains no cycle and the result reports disagreement.

## Disagreement vs incomplete extraction

- Incomplete extraction, unresolved local dependencies, stale Madge revisions, and scope mismatches
  return `available: false` and `status: 'unavailable'` with no cycle claims and the exact
  `unavailableReasons` per revision.
- Complete, scope-aligned revisions with differing modules or directed edges return
  `available: true`, `status: 'disagreed'`, and per-revision `missingModules` and `missingEdges`
  diagnostics alongside any cycles supported by the edge intersection.
- Reordered inputs, duplicate edges, and external dependency-cruiser entries produce identical
  normalized output. Existing adapter bounds (1,000 files/modules and 10,000 dependency entries)
  apply.

## Offline limits

This helper compares caller-supplied decoded reports only. It does not prove tool execution,
authenticate dependency-cruiser revision provenance, inspect files on disk, or establish runtime
import behavior.
