# Retry taxonomy diamond conflicts

`detectRetryTaxonomyDiamondConflicts` checks a caller-normalized multiple-inheritance
error taxonomy for ambiguous inherited retry dispositions under an explicitly
declared precedence policy.

## Scope and behavior

- Only the `nearest-ancestor` precedence rule is evaluated. Any other valid
  precedence rule identifier returns `unsupported-precedence-rule` without
  assuming a language's inheritance resolution order (such as C3 linearization or
  left-to-right DFS).
- For each class without a local `retryable` or `terminal` override and without a
  single unambiguous explicit tie break, the checker performs a level-by-level
  breadth-first traversal over sorted parent IDs.
- Shared ancestors reached through multiple paths (diamonds, including asymmetric
  paths) are deduplicated at their minimum distance.
- When both `retryable` and `terminal` ancestors appear at the same minimum
  distance, the checker emits `ambiguous-inherited-disposition` with deterministic
  `retryableWitnesses`, `terminalWitnesses`, and deduplicated source coordinates.
- A nearer ancestor override suppresses deeper opposing declarations.
- Local explicit dispositions (`retryable` or `terminal`) override inherited
  conflicts. Explicit `unknown` dispositions on the class or at the nearest
  inherited distance produce `inconclusive`.
- Missing parent references (`missing-parent`), reachable cycles and self-loops
  (`inheritance-cycle`), and conflicting tie breaks on a class (`inconclusive`)
  remain inconclusive rather than producing a partial resolution.
- Declarations, parent lists, witnesses, source coordinates, and diagnostics are
  sorted deterministically so shuffled inputs yield identical output. Inputs are
  never mutated.

## Bounds and validation

Inputs are validated strictly and rejected with `invalid normalized input` when
malformed, containing duplicate class IDs, mismatched repository/revision source
bindings, or exceeding limits:

- 500 classes
- 32 parents per class
- 2,000 total inheritance edges
- 500 tie-break records
- 20,000 total traversal steps (beyond this limit the result sets `truncated: true`
  and emits `inconclusive`)
- 1,000 diagnostics

Extra properties on supplied source objects are stripped from diagnostics.

## `static_tool` limits

- All diagnostics carry `evidenceLevel: 'static_tool'`. This is an offline check
  over caller-supplied normalized records, not proof that a runtime classifier,
  test suite, chaos drill, or production retry handler ran.
- The module does not parse language source files, infer language-specific
  inheritance semantics, or classify runtime exceptions.
- Extracting accurate inheritance graphs, authenticating repository revisions, and
  integrating with the ResilienceGuard Tier 0 tool-pack sandbox remain open for
  their callers and owners.
