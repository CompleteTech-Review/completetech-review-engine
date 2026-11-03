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

## Change control

- The manifest is versioned. A change that affects items, gates or coverage requires
  a new version and an approval bound to that version (#241).
- Approving an older version does not authorize a newer manifest.
- Do not hand-edit the JSON mirror; regenerate it from the YAML source.
- The requirements register and coverage matrix must stay consistent with the
  manifest; the validator enforces that every requirement has coverage and every task
  is covered.
