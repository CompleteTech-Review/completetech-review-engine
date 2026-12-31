# Offline Project item membership and label mirror drift comparison

`scripts/reconciler_item_drift.py` extends offline drift reporting to Project v2
item membership and managed `status:*` / `priority:*` mirror labels. It compares
an approved manifest, a trusted Project identity, and a caller-supplied
synthetic snapshot of repository issues and Project items.

It reuses `load_manifest`, `ManifestError`, `marker_key`, `marker_keys`,
`mirror_labels`, `MIRROR_PREFIXES`, `STATUS_MIRRORS`, and `PRIORITY_MIRRORS`
from `scripts/ctr_plan.py`. It performs no network calls, label writes, repairs,
comments, or sync CLI changes, never infers acceptance, and never copies issue
bodies into diagnostics.

## CLI usage

```bash
python3 scripts/reconciler_item_drift.py planning/manifest.yaml trusted-project.json capture.json
```

The command emits deterministic, ASCII-safe JSON and exits `0` for `verified`,
`1` for `drift` or `unverified`, and `2` for invalid input or read errors.

## Input contract

### Manifest

A YAML or JSON manifest containing:

- `defaults.org` and `defaults.repo` (nonempty strings, forming the expected
  `org/repo` identity).
- `items`: list of objects with unique nonempty string `key` values.

### Trusted Project identity

A JSON object matching the reconciler write-scope contract:

```json
{
  "org": "CompleteTech-Review",
  "number": 7,
  "node_id": "PVT_kwDOExample7",
  "title": "CompleteTech Review"
}
```

### Capture format

A JSON object with:

- `complete` (required boolean): whether the caller considers the snapshot
  complete.
- `repository` (optional string): default `org/repo` applied to records that
  omit their own `repository` field. Checked against `defaults.org/defaults.repo`.
- `project` (required for verification): observed Project identity, with a
  nonempty `node_id`/`id` or both `org` and `number`. This identifies the
  Project item collection even when empty. Supplied `node_id`/`id`, `number`,
  `org`, and `title` are checked against the trusted Project identity. Missing
  identifying fields produce an incomplete read and withhold missing membership.
- Pagination flags (optional): `page_info` / `pagination`,
  `issues_page_info` / `issues_pagination`, `project_items_page_info` /
  `project_items_pagination` (with `hasNextPage` or `has_next_page`), plus
  `issues_complete` and `project_items_complete` booleans.
- `issues`: list of issue observation objects:
  - `number`: positive integer (required).
  - `repository` (or `repo`): optional `org/repo` string.
  - `body`: optional string parsed only via `ctr_plan.marker_keys` /
    `ctr_plan.marker_key`. Never emitted in diagnostics.
  - `labels`: list of label strings. Omitting `labels` records an incomplete
    read. Only labels with `ctr_plan.MIRROR_PREFIXES` (`status:`, `priority:`)
    are compared; unrelated labels are ignored.
  - `complete`, `labels_complete`, `labels_page_info`: optional completeness
    signals.
- `project_items`: list of Project item observation objects:
  - `id`: optional nonempty Project item node ID string.
  - `issue_number` (or `number` or `content.number`): positive integer.
  - `repository` (or `repo` or `content.repository`): optional `org/repo`
    string. A foreign item sharing an issue number with an expected-repository
    issue is separated under `wrong_repository`.
  - `project_id`, `project_number`, `project_org`, `project_title`: optional
    per-item Project identity fields checked against the trusted Project; items
    without them inherit the capture-level Project identity.
  - `fields`: object containing `Status` and `Priority`. Omitting `fields` or
    either required key records an incomplete read rather than label drift.
  - `fields_complete`, `fields_page_info`: optional completeness signals.

## Diagnostics

All diagnostic lists are sorted deterministically, bounded to at most 256
entries per list (with a `truncated` map) and 160 characters per text value
(with control characters stripped):

- `missing_project_membership`: unambiguously bound manifest items missing from
  the trusted Project (withheld when Project item pagination is incomplete).
- `duplicate_bindings`: duplicate issue numbers, multiple `ctr-key` markers on
  one issue, duplicate `ctr-key` bindings across issues, duplicate Project items
  for one issue, or duplicate Project item IDs across issues.
- `wrong_repository`: capture, issue, or Project item records belonging to a
  repository other than `defaults.org/defaults.repo`.
- `label_mirror_drift`: missing and surplus managed `status:*` / `priority:*`
  mirror labels compared against `ctr_plan.mirror_labels(Status, Priority)`.
- `incomplete_reads`: incomplete capture flags, unfinished pagination, omitted
  Project identity, omitted or incomplete `labels`/`fields`, missing
  `Status`/`Priority` field reads, or
  unrecognized `Status`/`Priority` values.
- `project_mismatch`: observed Project identity values disagreeing with the
  trusted Project identity.
- `unmapped_manifest_keys`: manifest keys without an unambiguous observed issue.

## Verification status

- `verified`: complete, unambiguous reads with zero uncertainty, zero missing
  Project membership, and zero label mirror drift.
- `drift`: complete, unambiguous reads with confirmed missing Project
  membership or mirror label drift.
- `unverified`: any incomplete read, project mismatch, wrong repository,
  duplicate binding, or unmapped manifest key.

`acceptance_inferred` is always `false`.

## Offline limits

This comparator reads only caller-supplied synthetic snapshots. Live REST and
GraphQL collection, pagination proof, dedicated GitHub App authentication,
`triage:reconcile` writes, report comments, and repair with read-back remain
outside this module and open for the reconciler owner.

## Offline test

```bash
python3 -B -m unittest discover -s scripts/tests -p test_reconciler_item_drift.py
```
