# Offline Trivy config projection

`projectTrivyConfig` is an internal offline projection in
`packages/evidence/src/trivy-config-projection.ts` for InfraSentry Tier 0 Trivy
configuration scan results. It accepts bounded, caller-decoded misconfiguration
observations together with caller-verified execution metadata, a pinned
`trivy-config` tool version, the reviewed revision, and a manifest inventory of
exact repository-relative file paths with inclusive changed line ranges.

## Supported subset

- Only misconfiguration observations (`class: 'config'` or omitted) are accepted.
  Vulnerability scanning and other Trivy classes are rejected.
- Execution metadata must declare `toolName: 'trivy-config'`, `tier: 0`, a
  bounded `toolVersion`, a bounded `reviewedRevision`, `executionAttributed`,
  and `reportComplete`.
- Every observation must match the pinned `toolVersion` and `reviewedRevision`;
  mismatches throw immediately.
- Paths are validated and matched with `repositoryRelativePath` and
  `indexChangedLines` (plus `matchChange` from `./changed-lines.js`). A single
  leading `./` on an observation path is normalized; absolute, traversing,
  backslash, colon, or control-character paths are rejected.
- Multi-line spans that overlap an explicit changed range map to `changed_line`;
  locations inside an inventoried file outside its changed ranges map to
  `changed_file`; locations in inventoried files without changed ranges map to
  `unchanged_file`; paths outside the inventory or missing line ranges map to
  `unmapped`.
- Raw snippets, free-form messages, resolutions, and other unprojected fields
  are discarded. Only rule identity, status, severity, normalized location,
  change match, and eligible evidence level are returned.
- Failed checks (`fail`), passed checks (`pass`), exceptions (`exception`),
  unavailable checks (`unavailable`), and conflicting duplicates (`conflicts`)
  are returned in separate buckets and counted independently.
- Identical duplicates for the same `(ruleId, path, startLine, endLine)` are
  deduplicated; conflicting duplicates are recorded in `conflicts` with a
  `conflicting-results` diagnostic without choosing a winner.

## Evidence ceiling and completeness

Only `fail` and `pass` checks on exact in-scope inventory files with a line
range qualify for `evidenceLevel: 'static_tool'`, and only when
`executionAttributed`, `reportComplete`, and `inventoryComplete` are all `true`.
Exceptions, unavailable checks, conflicts, out-of-scope paths, missing locations,
missing line numbers, partial reports, incomplete inventories, and unattributed
executions never receive `static_tool`.

## Bounds and exclusions

Inputs are bounded to `CHANGED_MAX_FILES` inventory files, `CHANGED_MAX_LINES`
changed lines (enforced by `indexChangedLines`), 10,000 observations, and bounded
identifier, version, revision, and line values. The helper is pure and performs
no I/O, tool execution, downloads, credential handling, or UI changes. It is
internal and is not re-exported from `packages/evidence/src/index.ts`. Runtime
owners remain responsible for sandbox execution, version pinning, authentication
of execution metadata, snapshot binding, and decoding Trivy output into the
input contract.
