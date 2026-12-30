# Offline Go package boundary evidence

`compareGoPackageBoundaries` checks caller-supplied package boundary rules against
two decoded Go package inventories (`base` and `head`) using the same
`GoImportRevision` input contract as `compareGoImportCycles`. It derives direct
internal import edges and delegates comparison to `compareImportBoundaries` to
classify violations in `head` as `new` or `persistent`.

Each revision must assert `inventory.complete === true` and supply its own
explicit `inScope` and `externalDependencies` lists. Only packages listed in
`inScope` participate in the internal edge graph. Imports to identities in
`externalDependencies` are excluded from the internal graph; all other imports
must resolve to an `inScope` package.

Boundary rules are explicit `{ rule, sources, targets }` entries supplied by
the caller. `rule` must be a unique valid rule identifier matching
`[A-Za-z0-9][A-Za-z0-9_.:-]*` (up to 128 characters). `sources` and `targets`
must be non-empty arrays of unique, exact, case-sensitive Go import paths (up to
512 characters, no empty, `.`, or `..` segments). Matching is strictly by exact
full import path, never by short package name or inferred directory layout. An
empty `rules` array is valid and reports no violations.

Missing scoped packages, incomplete inventories, package listing errors,
duplicate package/scope/external/rule identities, overlap between `inScope` and
`externalDependencies`, unresolved imports, malformed values, empty rule
source/target sets, or inputs exceeding bounds (1,000 packages, 10,000 imports,
1,000 rules, 10,000 rule member entries, or 10,000 derived violations per
revision) return `{ status: 'inconclusive', diagnostics: [{ code: 'inconclusive' }], evidenceCeiling: 'static_tool' }`.

Complete results return `status: 'complete'`, the `import-boundary-delta`
`validatorVersion`, `evidenceCeiling: 'static_tool'`, and deterministically
ordered `violations` (sorted by code-unit order on `rule`, `source`, `target`).
Repaired dependencies present in `base` and removed in `head` are omitted from
`violations`. Multiple rules matching the same direct edge are all reported.

This internal module does not execute `go list`, resolve modules, infer rules
from directory names, mutate caller inputs, expose a package barrel export, or
claim runtime provenance. The pinned Tier 0 sandbox baseline and trusted CI
evidence integration remain open for their owners.
