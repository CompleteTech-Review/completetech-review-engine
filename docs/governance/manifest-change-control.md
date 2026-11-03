# Manifest change control

<!-- ctr-key: CTR-E01-F03-T04 -->
<!-- How the approved planning manifest changes and how approvals bind to a version. -->

The planning manifest is the approved program plan. This document records how it
changes: only through reviewed pull requests, validated by CI, and approved per
version. It backs the change-control rule in the
[register of sources of truth](03-register.md#5-change-control).

## 1. The manifest is the approved plan

`planning/manifest.yaml` is the canonical manifest and `planning/manifest.json`
is its generated mirror (see the register, section 1). The manifest records its
own version under `manifest.version` (`v1`, `v2`, …) and the approved version
under `approval:`. An approval authorizes exactly one manifest version; it is
not a standing permission to edit the file.

## 2. Changes land only through reviewed pull requests

- Every manifest change is a pull request. Direct pushes to `main` are not a
  change path for planning files.
- [CODEOWNERS](../../.github/CODEOWNERS) requires owner review on `planning/`
  (the `/planning/` rule names `@CompleteDotTech`), so every manifest diff is
  owner-reviewed before merge.
- The PR description states what changed and why, and bumps
  `manifest.version` when the manifest content changes.

## 3. CI validates the manifest

The `manifest` job in [`ci.yml`](../../.github/workflows/ci.yml) runs
`pnpm manifest:validate` (the script `scripts/validate-manifest.mjs`). It
fails the pull request when the manifest:

- is missing a required top-level section (`manifest`, `defaults`, `taxonomy`,
  `milestones`, `items`) or has no valid `manifest.version` (`v` + digits);
- has an item without `key`, `level` or `title`, or two items with one key;
- names a `parent`, `blocked_by` entry or `milestone` that does not exist;
- contains a parent cycle (an item is its own ancestor) or a `blocked_by` cycle;
- uses a `level` outside Program, Epic, Feature, Task and Spike;
- uses a label outside the `category:value` shape (`^[a-z-]+:[a-z0-9-]+$`).

It also checks `planning/views.yaml`: the file must parse, view names must be
unique, and `group_by` / `visible_fields` entries must be non-empty strings.
Run the same check locally before pushing: `pnpm manifest:validate`.

Schema, references and acyclicity are mechanical; CI checks only these. Whether
a change is right is still the owner's judgement in review.

## 4. The approval comment

The owner approves a manifest change by commenting on the approving pull
request, using exactly this format:

```
approved manifest vN <sha12>
```

- `vN` is the manifest version the PR lands (for example `v2`).
- `<sha12>` is the first 12 hex characters of the git blob SHA of
  `planning/manifest.yaml` in the PR head:

  ```
  git rev-parse <pr-head>:planning/manifest.yaml
  ```

The comment binds the approval to that version and that content. A later reader
can recompute the blob SHA of any commit and tell whether it carries an approved
manifest. An approval of `vN` never authorizes `vN+1`.

## 5. What invalidates an approval

Any change to `planning/manifest.yaml` content invalidates earlier approvals:

- the manifest version must be bumped (`vN` becomes `vN+1`), and
- a fresh approval comment is required for the new version and blob.

Editing anything the validator checks, an item's scope, acceptance, blockers,
milestones or the taxonomy counts as a manifest change. Regenerating
`planning/manifest.json` from an unchanged `manifest.yaml` does not, provided
the version and content of `manifest.yaml` are untouched.
