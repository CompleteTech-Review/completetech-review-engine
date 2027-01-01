# FrontendForge paired framework lint regressions

`compareFrameworkLintSnapshots` is an internal offline comparator built on
[projectFrameworkLintEvidence](framework-lint-evidence.md) and
[selectToolConfigSource](tool-config-source.md). It compares a `base` and `head`
Tier 0 ESLint JSON snapshot without running ESLint, loading plugins, executing
repository configuration, or modifying package exports.

## Supported subset

- **Comparable provenance checks:** Before classifying diagnostics, both
  snapshots must pass ESLint JSON normalization and agree on:
  - Config source and `configurationRef` resolved by `selectToolConfigSource`.
    On forks (`baseRepositoryId !== headRepositoryId`), repository config refs
    are ignored and platform configuration is required.
  - ESLint `toolVersion` (Tier 0) and attested `origin` (`executed` maps to
    `static_tool`; `caller_claimed` and `model_inferred` remain
    `model_inferred`).
  - Pinned plugin sets (`name` and `version`, order-independent).
  - Selected framework `ruleIds` sets (order-independent).
  - Any mismatch returns `{ status: 'incomparable', reason }` rather than
    reporting false regressions or clean output.
- **Stable occurrence identities:** Callers supply `occurrenceIdentities`
  binding each `(path, ruleId, indexInFile)` slot (zero-based order among
  active selected diagnostics with the same rule ID in one file) to an
  independent stable `id`. File moves and line shifts alone keep matched
  diagnostics in `existing` while preserving the `head` location and
  changed-line classification. Duplicate IDs, duplicate slot bindings, missing
  bindings, or reusing the same ID for a different `ruleId` across snapshots
  return `{ status: 'incomparable', reason: 'ambiguous_identity' }`.
- **Classification and completeness:**
  - Matched diagnostics with strictly higher severity (`high` > `medium` >
    `info`) go to `escalations` with `previousSeverity`.
  - Other matched diagnostics go to `existing`.
  - Unmatched `head` diagnostics go to `newDiagnostics` only when `base` is
    marked `complete` and has zero parse errors; otherwise they go to
    `indeterminate`.
  - `completeness.partial` is `true` and `completeness.absenceClaimAllowed` is
    `false` whenever either snapshot is incomplete or contains parse errors.
- **Prose redaction:** Raw ESLint `message` strings (including fatal parse error
  messages) are omitted from every returned object. Parse errors are surfaced
  only as counts.
- **Attribution:** Output preserves `head` `path`, `startLine`, `endLine`,
  `change`, `source`, and `evidenceLevel`. Only `origin: 'executed'` yields
  `static_tool`; unexecuted origins stay `model_inferred`.

## Limitations and open items

- This module is internal to `@ctr/evidence` and is not exported from the
  package entry point.
- It trusts the caller to supply authoritative report bytes, repository IDs,
  plugin pins, rule selections, `origin`, `complete` flags, and stable
  occurrence identities. It does not authenticate execution or compute
  AST/blame-based occurrence IDs.
- It compares only active diagnostics for explicitly selected rule IDs;
  suppressed diagnostics remain inert and are validated by the underlying
  normalizer.
- It does not execute ESLint or any repository configuration, package pinned
  plugins, integrate with CI/runtime workflows, update agent manifests, or
  establish live end-to-end acceptance for issue #505.
