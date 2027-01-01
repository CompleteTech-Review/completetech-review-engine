# Offline Go test-import isolation comparator

`compareGoTestImportIsolation` accepts two complete, caller-decoded Go package
inventories containing ordinary (`imports`), internal test (`testImports`), and
external test (`xTestImports`) import lists. It never invokes the Go toolchain
and remains internal to `@ctr/evidence` without changing package exports, live
execution, or policy.

## Supported subset and semantics

- **Production cycles**: Ordinary `imports` only are passed to
  `compareGoImportCycles`. Test imports never participate in the production
  import graph, so test-only back-edges cannot create production cycles, while
  moving an import from test lists into `imports` reports a `new` production
  cycle when it closes a cycle.
- **Test-only dependency edges**: For each in-scope package, `testImports` and
  `xTestImports` targets that are in scope and not already present in that
  package's ordinary `imports` are recorded as test-only edges. Overlapping
  imports already in `imports` are treated as production dependencies and
  excluded from `testOnlyEdges`.
- **Internal vs. external test suites**: Internal test edges carry
  `kind: 'internal_test'` with `source: package`. External test edges carry
  `kind: 'external_test'` with `source: '${package}_test'`, keeping external
  test packages distinct from the package under test so an external test
  importing its own package cannot create a false self-cycle.
- **Module-qualified identity**: All package and test-suite identities use the
  full Go import path rather than short package names, so identical short names
  in separate modules remain distinct.
- **Delta classification**: Each head test-only edge is marked `existing` when
  the same `(package, kind, source, target)` edge was also test-only in base,
  or `new` otherwise. `gainedTestOnlyEdges` contains the `new` subset.
- **Determinism and bounds**: Inputs are bounded to 1,000 package records and
  10,000 combined imports (`imports`, `testImports`, and `xTestImports`) per
  revision. Outputs are deduplicated and sorted using code-unit order.

## Inconclusive conditions and limits

The comparator returns `status: 'inconclusive'` with `evidenceCeiling: 'static_tool'`
when either revision has an incomplete inventory, a non-empty package error,
missing scoped packages, duplicate package/scope/external identities, scope and
external overlap, malformed or non-array import lists, invalid paths, unresolved
imports (including in `testImports` or `xTestImports`), or inputs exceeding the
bounds above.

All results carry `evidenceCeiling: 'static_tool'`. This module does not run
`go list`, resolve modules, verify provenance, or imply that tests ran. Live
Tier 0 sandbox execution, package exports, and trusted evidence integration
remain open for their owners.
