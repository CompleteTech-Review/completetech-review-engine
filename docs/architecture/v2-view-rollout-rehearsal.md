# V2 view rollout rehearsal

`scripts/tests/test_v2_view_rollout.py` rehearses the two Stage V2 additive view
rollout groups offline against the real `planning/views.yaml` registry and
`compare_views` from `scripts/planning_view_drift.py`.

The two groups match the planning issues:

- `#253` (`CTR-E01-F07-T01`): `Decomposition QA`, `Taxonomy Audit`, `Agent Groups`,
  `Risk & Compliance`
- `#254` (`CTR-E01-F07-T02`): `Cross-Area Handoffs`, `Ownerless Work`,
  `Evaluation Gate`

`Roadmap` (`requires_dates: true`) stays separate and is never added by either
group. It waits until the owner decides dates (`--with-roadmap`).

## Offline command

Run the rehearsal test:

```bash
python3 -B -m unittest scripts/tests/test_v2_view_rollout.py
```

Compare a captured inventory file directly against the registry:

```bash
python3 scripts/planning_view_drift.py planning/views.yaml inventory.json
```

## What the rehearsal verifies

Starting from an independent synthetic capture containing all seven V1 views, an
unrelated custom view, and a partially installed `#253` group (`Decomposition QA`
already present), the test checks both rollout orders (`#253` then `#254`, and
`#254` then `#253`):

- Only missing views belonging to the requested group are added.
- All pre-existing views, settings and synthetic identifiers (`id`, `number`,
  `owner`) survive unchanged.
- `missing_views` shrinks by exactly the added names in each step, leaving only
  `Roadmap` after both groups are added.
- Repeating the rehearsal for either group adds nothing and leaves the capture
  unchanged.

## Why a missing-view list alone cannot authorize changes

The rehearsal also exercises four cases where a caller must refuse to act on
`missing_views` alone:

- **Existing divergent view**: `compare_views` still populates `missing_views`
  when `complete` is `true` and names are unambiguous, even though
  `divergent_settings` is non-empty.
- **Duplicate name in the capture**: `ambiguous_names` is non-empty, `status` is
  `unverified`, and `missing_views` is empty.
- **Incomplete discovery**: when `complete` is `false`, `status` is `unverified`
  and `missing_views` is empty.
- **Unobserved fields**: when `complete` is `true` and names are unambiguous,
  `missing_views` can still be populated while `unobserved_fields` is non-empty
  and `status` is `unverified`.

In each case, the rehearsal refuses to add any view and leaves the capture
untouched.

A duplicate name in `planning/views.yaml` is a registry error: `compare_views`
raises `ValueError` instead of returning a drift report. The planning drift tests
cover this case.

## Scope and administrator readback

This rehearsal is strictly offline. It does not edit `planning/views.yaml`, does
not invent live GitHub Project IDs, and adds no write client.

After the M1 exit gate (`CTR-E01-F08-T02` / `#257`) is accepted, a Project
administrator must still:

1. Capture a complete, unambiguous inventory from the live GitHub Project v2.
2. Create only the missing views for `#253` and `#254` from `planning/views.yaml`,
   leaving all existing views unchanged.
3. Read back each view's live ID, number and owner from the Project and update
   the view registry from that readback.
4. Keep `Roadmap` separate until the owner decides Start date and Target date
   values.
