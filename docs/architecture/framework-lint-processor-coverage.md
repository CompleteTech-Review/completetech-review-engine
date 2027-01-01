# Framework lint processor coverage

`compareFrameworkLintProcessorCoverage` is an internal, offline Tier 0 helper in
`packages/evidence/src/framework-lint-processor-coverage.ts` that detects when
an ESLint framework processor stops returning one or more embedded `script` or
`template` blocks inside retained component files. It is not exported from the
shared `@ctr/evidence` package entry point, and it leaves manifests and sandbox
wiring unchanged.

## Configuration and trust model

- Both baseline and head snapshots resolve their configuration source and exact
  rule IDs through [`selectFrameworkLintRules`](framework-rule-selection.md).
- On a fork (`baseRepositoryId !== headRepositoryId`), `selectToolConfigSource`
  chooses the platform configuration reference and ignores any repository
  configuration reference. Unknown repository identity, unavailable platform
  configuration, missing or ambiguous inventory entries, and execution
  mismatches return `status: 'unavailable'` with the failing side and reason.
- Both ESLint JSON reports are validated and projected through
  [`projectFrameworkLintEvidence`](framework-lint-evidence.md), preserving
  Tier 0 provenance (`toolName: 'eslint'`, `tier: 0`, non-empty `toolVersion`),
  full report validation, and fatal parse error separation.
- Evidence levels respect the `static_tool` ceiling: only when both baseline and
  head reports carry trusted `origin: 'executed'` does the result report
  `source: 'static_tool'` and `evidenceLevel: 'static_tool'`. Any
  `caller_claimed` or `model_inferred` origin keeps the combined result at
  `source: 'model'` and `evidenceLevel: 'model_inferred'`.
- This helper is pure and offline: it never invokes ESLint, loads ESLint
  plugins, evaluates repository configuration, or executes project code.

## Input contract

Each snapshot (`baseline` and `head`) supplies:

- `ruleSelection`: `FrameworkRuleSelectionInput` resolved via
  `selectFrameworkLintRules`.
- `report`: raw ESLint JSON bytes, together with `provenance`, `origin`,
  `changedFiles`, and optional `repositoryRoot`.
- `fileCoverage`: normalized file-level coverage (`inventoryComplete` plus
  unique file entries with `path`, `status: 'completed' | 'skipped' | 'not_measured'`,
  and optional effective `processor: { plugin, pluginVersion, processor } | null`).
- `processorCoverage`: processor block coverage (`inventoryComplete` plus unique
  `(path, blockId)` entries with `blockKind: 'script' | 'template'`, optional
  `virtualFilename`, and `processor: { plugin, pluginVersion, processor }`).
- `sourceBlocks`: required on `head` (optional on `baseline`) with
  `inventoryComplete`, retained source `files`, and explicit stable embedded
  `blocks` (`path`, `blockId`, `blockKind`, and optional 1-based inclusive
  `startLine`/`endLine`).

### Validation and invariants

- Bounds are enforced up front (`maxFiles = 2000`, `maxBlocks = 4000`,
  `maxInventoryEntries = 2000`, `maxIdentifierLength = 512`,
  `maxVirtualFilenameLength = 4096`). Sparse arrays, duplicate files, duplicate
  `(path, blockId)` entries, traversal paths, and unsafe characters reject with
  `NormalizationError`.
- Paths in `fileCoverage`, `processorCoverage`, and `sourceBlocks` are
  normalized against `repositoryRoot` using the same repository-relative path
  rules as `projectFrameworkLintEvidence`.
- Within each snapshot, every processor-covered block must belong to a file with
  `fileCoverage.status === 'completed'`, agree with that file's single active
  processor identity, and agree on `blockKind` with `sourceBlocks` when present.
  ESLint report diagnostics and parse errors cannot contradict `skipped` or
  `not_measured` file coverage.
- Matching uses explicit stable `(path, blockId)` keys only. `virtualFilename`
  is validated when present, never used for identity, and never copied into
  output. Extra untrusted fields on caller objects are never copied, and all
  returned structures are frozen.

## Outcomes

The discriminated union keeps non-comparable and incomplete states separate from
attributed coverage losses:

- `unavailable`: configuration selection or execution attestation failed on
  `baseline` or `head`.
- `missing_evidence`: a required report, file coverage inventory, processor
  coverage inventory, or head source block inventory was omitted.
- `partial_report`: one or more inventories reported `inventoryComplete: false`.
  Absence of blocks is never treated as a processor coverage loss when either
  inventory did not complete.
- `compared` / `incomplete`: classifies each baseline-covered block in
  deterministic `(path, blockId)` order:
  - `coverageLosses`: the component file is retained in head source, the block
    remains present in head source with matching `blockKind`, both baseline and
    head completed file coverage without fatal parse errors on that file, and
    the head processor stopped returning the block. Each loss preserves `path`,
    `change`, `blockId`, `blockKind`, `baselineProcessor` (including
    `plugin`, `pluginVersion`, and `processor`), and `headProcessor` (or `null`
    when no processor remained active on the file).
  - `retainedCoverage`: the block remains covered on head, including across
    reordered virtual filenames and processor replacements with equivalent
    coverage (`processorReplaced: true`).
  - `sourceDeleted`: the block (`block_deleted`) or entire component file
    (`file_deleted`) was removed from head source.
  - `indeterminate`: blocks that cannot be classified as lost, retained, or
    deleted (`baseline_parse_error`, `head_parse_error`,
    `head_file_not_covered`, `head_file_skipped`, `head_file_not_measured`, or
    `block_kind_changed`). Any indeterminate entry sets top-level `status` to
    `'incomplete'`, while preserving `parseErrors` from `framework-lint-evidence`.

## Limitations

- The helper does not parse component source files, infer stable block IDs from
  virtual filenames, run ESLint, load framework plugins, or verify that caller
  inventories are authentic or bound to the reviewed commits; trusted upstream
  boundaries must establish repository authorization, commit binding, and
  execution attestation.
- Pre-existing blocks that were never covered on baseline are not reported as
  coverage losses.
- File renames are not heuristically correlated; a deleted path is classified as
  `file_deleted` unless the caller supplies aligned paths.
- Shared package exports, agent manifests, sandbox execution wiring, UI
  surfaces, and live verification remain outside this internal module. The
  original Spec v1.2 sections referenced by #505 are unavailable, so synthetic
  module tests do not establish full issue acceptance.
