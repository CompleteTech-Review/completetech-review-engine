# Offline Go entrypoint external dependency fanout detector

`detectGoEntrypointExternalFanout` is an internal `@ctr/evidence` module that
compares two complete `GoImportRevision` inventories from `go-import-graph.ts`
and reports external dependencies newly reachable from each retained entry
package, even when the same external dependencies were already imported
elsewhere in the repository.

## Input requirements and bounds

- Both `base` and `head` must use the `GoImportRevision` representation with
  `inventory.complete === true`, explicit `inScope` paths, and explicit
  `externalDependencies`.
- `entrypoints` must be an array of at most 1,000 unique, valid package import
  paths. Only entrypoints declared in `inScope` in both `base` and `head` are
  retained and analyzed.
- Partial listings (`complete !== true`), package errors, unclassified imports
  (targets present in neither `inScope` nor `externalDependencies`), missing
  `inScope` package records, duplicate package/`inScope`/`externalDependencies`/
  `entrypoints` entries, overlap between `inScope` and `externalDependencies`,
  malformed paths (empty, over 512 characters, invalid characters, or `.`/`..`
  segments), and inventories exceeding 1,000 packages or 10,000 total imports
  return `status: 'inconclusive'` with diagnostic `'inconclusive'`.

## Traversal and witness semantics

- Traversal follows only declared internal (`inScope`) packages and stops at
  each explicitly declared external import, even if that external package also
  appears in `inventory.packages` with its own imports.
- Reachability is evaluated independently per retained entrypoint:
  - Moving an external import from one command to a shared library reports an
    addition only for retained entrypoints that did not already reach that
    dependency in `base`.
  - Removing one route while another route to the same external dependency
    remains reachable from the same entrypoint does not report an addition.
- Breadth-first search over sorted internal adjacency lists checks each node's
  sorted external imports upon dequeue. Internal cycles are handled safely with
  a per-search visited map. The first discovered path to any external dependency
  is guaranteed to be a shortest path, and on equal-length ties it is the
  lexicographically smallest witness in code-unit order regardless of input
  ordering.
- Each addition reports `entrypoint`, `dependency`, `witness`, `hopCount`, and
  internal `intermediates`.
- Traversal is bounded to 100,000 inspected internal and external edge steps
  across searches (returning `status: 'inconclusive'` with diagnostic
  `'traversal-limit-exceeded'` when exceeded). Output is capped at 1,000
  additions with `truncated: true`.

## Evidence limits

- Results carry `evidenceCeiling: 'static_tool'` and are strictly descriptive.
  The module does not execute `go list`, download modules, assess severity or
  risk, or verify upstream provenance.
- `GoPackageObservation` records a single `imports` array without separate build
  profile or test-import fields; callers must ensure `base` and `head` come from
  comparable scopes.
- This module remains internal to `@ctr/evidence`; shared package exports and
  live Tier 0 sandbox execution are unchanged. Pinned tool execution and
  normalizer integration remain open for their owners.
