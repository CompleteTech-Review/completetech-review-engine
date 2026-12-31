# Offline Go import path shortening detector

`detectGoImportPathShortening` is an internal `@ctr/evidence` module that
compares two decoded `GoImportRevision` graphs from `go-import-graph.ts` and
identifies newly added direct Go package dependencies that bypass at least one
intermediate package while leaving reachability unchanged.

## Input requirements

- Both `base` and `head` must use the `GoImportRevision` representation with
  `inventory.complete === true`, explicit `inScope` paths, and explicit
  `externalDependencies`.
- The caller must supply `baseProfile` and `headProfile` (`targetOS`,
  `architecture`, `buildTags`, and `importScope` of `'production'` or
  `'includes-tests'`) and set `scopeConfirmed: true`.
- Unconfirmed scopes return `status: 'inconclusive'` with diagnostic
  `'unconfirmed-scope'`. Mismatched build tags, target OS, architecture, or
  import scope (such as comparing `'production'` with `'includes-tests'`)
  return `status: 'inconclusive'` with diagnostic `'profile-mismatch'`.
- Incomplete inventories, package errors, duplicate package/scope/external
  identities, malformed paths or profiles, unresolved imports, and inputs
  above 1,000 package records or 10,000 imports return `status: 'inconclusive'`
  with diagnostic `'inconclusive'`.

## Matching and witness semantics

- Only newly added direct edges `from -> to` in `head` (where `from !== to`,
  both packages existed in `base`, and `from -> to` was absent in `base`) are
  evaluated.
- Disconnected packages (no prior path in `base`), preexisting direct edges,
  and self-edges are not reported.
- For each candidate source package, a breadth-first search on the normalized,
  lexicographically sorted `base` graph finds the shortest prior indirect path
  (`priorWitness`, length at least 3 nodes / 2 edges). On equal-length ties,
  exploring adjacency lists in code-unit order guarantees the
  lexicographically smallest witness regardless of input ordering.
- Each reported entry records the new edge identity (`{ from, to }`),
  `priorWitness`, `hopCount`, and bypassed `intermediates`.
- Traversal is bounded to 100,000 inspected edge steps across searches
  (returning `'traversal-limit-exceeded'` if reached), and output is capped
  at 1,000 shortening entries with `truncated: true`. Cycles in either graph
  cannot cause non-termination because visited nodes are tracked per source
  search.

## Evidence limits

- Results carry `evidenceCeiling: 'static_tool'` and are strictly descriptive.
  The module does not infer that a shortened import path is an architectural
  violation, assign severity, run `go list`, resolve modules, or verify
  upstream provenance.
- `GoPackageObservation` stores a single `imports` array without separate
  test-import fields; callers are responsible for keeping `production` and
  `includes-tests` observations separated via `importScope`.
- This module remains internal to `@ctr/evidence`; shared package exports and
  live Tier 0 sandbox execution are unchanged. Pinned tool execution and
  normalizer integration remain open for their owners.
