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
- [CODEOWNERS](../../.github/CODEOWNERS) names the owner for `planning/`
  (the `/planning/` rule is assigned to `@CompleteDotTech`). Required
  code-owner review is **not yet machine-enforced** because the repository has
  one human identity and GitHub forbids self-approval. Until a second reviewer
  is added (#751), owner review is a process requirement, not a GitHub gate.
- The PR description states what changed and why, and bumps
  `manifest.version` when the manifest content changes.

## 3. CI validates the manifest

Every pull request that touches `planning/` runs the **Validate planning
manifest** job in [`planning.yml`](../../.github/workflows/planning.yml), which
executes the manifest validator (`scripts/ctr_plan.py validate`). A manifest
that is internally inconsistent fails the check: for example, a `parent` or
`blocked_by` reference that names an item which does not exist, or a hierarchy
or dependency graph that contains a cycle. The validator also covers schema
shape, the view registry and statistics, and the workflow runs the validator's
own test suite. Run the same check locally before pushing:
`python3 scripts/ctr_plan.py validate`.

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

The `approval.sha256` field recorded inside the manifest is separate from this
comment: the validator format-checks it only (64 lowercase hex characters) and
never recomputes it. The binding a reader can verify is the approval comment
above, against the git blob SHA of `planning/manifest.yaml`.

## 5. What invalidates an approval

Any change to `planning/manifest.yaml` content invalidates earlier approvals:

- the manifest version must be bumped (`vN` becomes `vN+1`), and
- a fresh approval comment is required for the new version and blob.

Editing anything the validator checks — an item's scope, acceptance, blockers,
milestones, views or the taxonomy — counts as a manifest change. Regenerating
`planning/manifest.json` from an unchanged `manifest.yaml` does not, provided
the version and content of `manifest.yaml` are untouched.

## 6. Scope of these checks

The planning workflow runs the validator and its cycle tests when a pull request
or push to `main` changes `planning/**`, the validator, its tests, this workflow,
CODEOWNERS or this guide. The repository contract tests check that the workflow,
CODEOWNERS and this guide stay aligned, and exercise the documented blob lookup
in a temporary Git repository. They do not run for unrelated changes, repeat
graph validation or provide an approval service.
GitHub does not enforce independent owner review while the repository has one
human identity; that remains a process requirement until the reviewer and
ruleset prerequisites described above are met.

## Sources

Authored and reviewed in
[#906](https://github.com/CompleteTech-Review/completetech-review/pull/906),
which was closed as superseded before merge: the validation mechanism it
described (a Node validator in a `manifest` job of `ci.yml`) was replaced by the
Python validator and the Validate planning manifest job on `main`
([#907](https://github.com/CompleteTech-Review/completetech-review/pull/907)).
This copy is that reviewed document with its CI description corrected to the
mechanism that actually runs.
