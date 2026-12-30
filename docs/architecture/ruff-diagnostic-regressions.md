# Offline Ruff diagnostic regression comparison

`compareRuffDiagnosticRegressions` compares two normalized `RuffChangeEvidence`
snapshots produced by `normalizeRuffChangeEvidence` across base and head using
caller-supplied, trusted 1-to-1 file and line correspondence.

## Supported input subset

- **Snapshots (`base`, `head`)**: each contains a normalized Tier 0 Ruff SARIF
  `RuffChangeEvidence` report, an explicit execution status
  (`complete` | `partial` | `failed`), and caller-supplied
  `RuffExecutionProvenance` (`toolName: 'ruff'`, `toolVersion`, `tier: 0`,
  `configDigest`, `executed`).
- **Line correspondence**: a bounded array of 1-to-1 `MappedFileCorrespondence`
  entries mapping `basePath` to `headPath` via strictly disjoint, equal-length
  `LineRangeMapping` segments. A base diagnostic maps only when its entire
  inclusive `[startLine, endLine]` range lies inside a single contiguous
  mapping segment.
- **Bounds**: capped at `RUFF_REGRESSION_MAX_DIAGNOSTICS` observations per side,
  `RUFF_REGRESSION_MAX_FILE_MAPPINGS` file mappings, and
  `RUFF_REGRESSION_MAX_LINE_MAPPINGS` total line range mappings. Repository paths
  are validated via `repositoryRelativePath`.

## Provenance and inconclusive outcomes

- A `static_tool` regression comparison is emitted only when both snapshots are
  `complete`, both report `executed: true`, each report's normalized tool
  version matches its execution provenance, and both snapshots share the same
  `ruff` version and `configDigest`.
- Any `failed`, `partial`, unexecuted, or provenance-mismatched snapshot returns
  `{ comparable: false, status: 'inconclusive', reason, evidenceLevel: null }`
  with empty diagnostic lists. It never implies a clean result or a
  `static_tool` claim.

## Matching and determinism

- Observations are sorted canonically before matching so output ordering and
  1-based `occurrenceIndex` values are independent of input order.
- Matching keys on `(mappedPath, ruleId, mappedStartLine, mappedEndLine)` with
  multiplicity (FIFO consumption within each bucket):
  - Matched findings whose file path or line range changed are reported under
    `shiftedPreExisting` (preserving file renames with mapped lines).
  - Matched findings at identical coordinates are reported under
    `unchangedPreExisting`.
  - Unmatched head findings overlapping changed lines (including added
    duplicates beyond base multiplicity) are reported under
    `newlyIntroducedChangedLine`, separate from shifted pre-existing ones.
  - Multiple violations at the same location remain distinct entries.
  - Remaining head and base findings are accounted for under
    `newlyIntroducedOther`, `unmappedHead`, `resolvedFromBase`, and
    `unmappedBase`.

## Evidence limits

- This helper is internal and offline: it is not exported from the package entry
  point, does not run Ruff or Python, and does not read repository source files.
- Unexpected fields attached to observations (such as source snippets or text)
  are not copied into output objects. All returned structures are frozen.
- A zero `newlyIntroducedChangedLine` count does not prove whole-file
  cleanliness, complete rule coverage, or that tests, drills, or load tests ran.
- Live sandbox execution, pinned Ruff runtime configuration, and durable
  provenance authority remain open for the evidence and CleanCode owners.
