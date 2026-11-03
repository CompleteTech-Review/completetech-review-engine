# Planning sources

<!-- ctr-key: CTR-E01-F03 -->

The approved manifest and its derived planning sources live here. They change only
through a pull request, and an approval binds to a manifest version.

| File | Purpose |
| --- | --- |
| `manifest.yaml` | Canonical approved manifest: taxonomy, requirements, gates, coverage and 884 work items |
| `manifest.json` | Generated JSON mirror; must match `manifest.yaml` |
| `requirements.md` | Requirement register (CTR-REQ and CTR-OPS) |
| `coverage.md` | Coverage matrix from requirements to tasks |
| `taxonomy.md` | Labels, issue types, fields and views |
| `views.yaml` | View registry |

## Validate

The validator checks required sections, unique keys and names, parent and
`blocked_by` references, hierarchy and dependency cycles, labels, milestones, field
values, gates, critical paths, view fields, requirement coverage and every derived
statistic. It also requires `manifest.json` to match `manifest.yaml`.

```bash
python3 -m pip install pyyaml
python3 scripts/ctr_plan.py validate
```

A pull request that touches `planning/`, the validator or its tests runs the
`Planning / Validate planning manifest` check. A cycle or an unknown reference fails
the check.

## Interim readiness sync (#242)

Until the planning reconciler ships, `sync` recomputes each item's Readiness,
Readiness Note, Status and the automation-owned `status:*`/`priority:*` mirror
labels from live GitHub state, and mirrors them onto the Project board. It maps
items to issues through the `<!-- ctr-key: KEY -->` marker in issue bodies.

```bash
python3 scripts/ctr_plan.py sync --dry-run   # the default: observe only
python3 scripts/ctr_plan.py sync --apply     # writes, capped at --max-writes (50)
```

- Ready window: the current milestone (lowest open M#) and the next one; items
  with open blocked-by issues are Blocked; `needs:*` labels mean Needs input;
  unclassified items (no `type:` label) route to Needs triage.
- Writes only: issue labels (mirror families — other labels survive), the issue
  milestone, and the Project's Status, Readiness, Readiness Note, Priority and
  Level fields. Issue bodies, assignees and issue state are never written in v1.
- Conservative: when a blocker has no live issue, sync reports the item as
  uncertain and writes nothing for it. When a human set Status to In progress,
  In review or Done, sync preserves that Status and its mirror label and reports
  the item; Readiness, the note, priority and level are still recomputed.
- Project field writes need a token with ProjectsV2 write access. The scheduled
  workflow uses `GITHUB_TOKEN`; if the board is not writable it records
  `project_error` and still syncs issue labels and milestones. A token with project
  scope is required before enabling full Project-field writes.
- Every run writes `sync-report.json` (git-ignored). The scheduled workflow
  (`.github/workflows/readiness-sync.yml`) uploads it as an artifact even when
  the run crashes. Scheduled runs stay observe-only until the repository variable
  `READINESS_SYNC_APPLY` is `true`; a manual `workflow_dispatch` with
  `dry_run=false` overrides that variable and applies writes.

## Change control

- The manifest is versioned. A change that affects items, gates or coverage requires
  a new version and an approval bound to that version (#241).
- Approving an older version does not authorize a newer manifest.
- `approval.sha256` in the manifest is format-checked by the validator only (64
  lowercase hex characters); it is never recomputed from the manifest content.
  The approval binds the version to the manifest blob at approval time — see
  [Manifest change control](../docs/governance/manifest-change-control.md).
- Do not hand-edit the JSON mirror; regenerate it from the YAML source.
- The requirements register and coverage matrix must stay consistent with the
  manifest; the validator enforces that every requirement has coverage and every task
  is covered.
