# Offline Madge cycle evidence path

`compareMadgeCycleEvidence` connects `normalizeMadgeImportGraph` and
`compareImportCycles` in one offline ArchGuard path. It accepts decoded `base`
and `head` Madge snapshots together with the trusted expected revisions and
pinned Madge tool version, verifies both snapshot bindings before comparing, and
returns `newCycles` separately from `existingCycles`.

## Required trusted inputs

The caller must supply the following inputs from trusted orchestration metadata
rather than trusting snapshot contents alone:

- `expectedBaseRevision`: the full 40- or 64-character hexadecimal Git object ID
  for the base snapshot.
- `expectedHeadRevision`: the full 40- or 64-character hexadecimal Git object ID
  for the head snapshot.
- `expectedToolVersion`: the pinned Madge version string required for both
  snapshots (non-empty, trimmed, at most 128 characters, matching
  `[A-Za-z0-9][A-Za-z0-9@.+_-]*`).
- `base` and `head`: decoded Madge adjacency snapshots carrying `adjacency`,
  `toolVersion`, `revision`, and an explicit `complete` flag.

Both snapshots are normalized with `normalizeMadgeImportGraph`, and both the
tool version and revision bindings are verified before `compareImportCycles` is
invoked. Swapped revisions, mismatched revisions, or mismatched tool versions
throw explicit errors and never produce a comparison result.

## Completeness assumptions and failure behavior

- Truncated extractions (`complete !== true`) fail before comparison.
- Every import target must appear as a key in its snapshot's adjacency map;
  keys with empty arrays represent known isolated modules, while missing target
  keys are rejected as incomplete graphs rather than assumed to be leaves.
- Safe repository-relative path segments and the shared 1,000-module /
  10,000-edge bounds from `normalizeMadgeImportGraph` and `compareImportCycles`
  are enforced on both snapshots.
- Duplicate edges are collapsed deterministically by `compareImportCycles`, and
  adjacency key/edge ordering does not affect the output.

## Output and scope limits

The returned object preserves `toolVersion`, `baseRevision`, `headRevision`,
`source: 'static_tool'`, `evidenceCeiling: 'static_tool'`,
`validatorVersion`, `adapterVersion`, module counts, and separate `newCycles`
and `existingCycles` arrays.

This helper is strictly offline: it does not execute Madge in a sandbox,
install dependencies, authenticate provenance that the stated tool actually ran,
or publish review comments. Those responsibilities remain outside this module.
