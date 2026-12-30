# Narrow authorized view repair

`scripts/reconciler_view_repair.py` implements an offline, fail-closed repair
step for one explicitly authorized divergent planning view setting. It reuses
`compare_views` and `OBSERVABLE_FIELDS` from `scripts/planning_view_drift.py`
and talks to local state only through injected `ViewRepairPorts`.

## Contract

`repair_view_setting(registry, project_id, authorization, ports, *, now=...)`
requires:

- A nonempty target `project_id` matching both `authorization.project_id` and
  the captured inventory's `project_id`.
- An explicit `RepairAuthorization` naming one view, one supported observable
  field, its nonempty `authorization_id` and `authorized_by`, the approved
  registry `expected_value`, the `prior_observed_value`, and a finite
  freshness window (`observed_at`, `max_age_seconds`).
- A complete, fresh captured inventory whose exact view name matches uniquely
  and whose current observed value still equals `prior_observed_value`.

The function never creates views, mutates the registry, grants authority or
performs GitHub/network calls.

## Outcomes

- `verified` (`applied=True`): `apply_setting` updated only the authorized
  field on the target view, and a post-write read-back confirmed the approved
  registry value via `compare_views`. The read-back timestamp must be finite,
  no earlier than the pre-write capture, and within the authorization's
  freshness window at the supplied verification time (`now`). The canonical
  snapshot of all other views and all other settings (observable and unmanaged)
  must match the pre-write capture. A verified receipt is emitted only when all
  of these checks pass.
- `already_aligned` (`applied=False`): the target setting already matches the
  approved registry value (for example, on replay after a verified repair). No
  write is performed and no duplicate repair receipt is emitted.
- `denied` (`applied=False`): invalid scope, project mismatch, registry value
  mismatch, unknown view, no divergence authorized, stale or future
  observations, or drift since authorization. No write is performed.
- `unresolved` (`applied=False`): unsupported or undeclared field, incomplete
  inventory, ambiguous target view, missing target view, or unobserved target
  field. No write is performed.
- `failed_apply` (`applied=False`): the local `apply_setting` port raised an
  error. No receipt is emitted.
- `failed_confirmation` (`applied=True`): read-back raised, returned an
  incomplete/mismatched/stale inventory, failed to confirm the approved value,
  or revealed any unexpected mutation to another view or setting. Stale
  includes a non-finite timestamp, a timestamp before the pre-write capture,
  or a timestamp outside the freshness window at `now`. No receipt is emitted;
  the write has already been attempted.

## Offline limits

This component exercises the narrow repair contract against injected local
ports only. Live GitHub App registration, authenticated Project v2 transport,
atomic conditional writes, durable append-only intent/outcome journals and live
end-to-end qualification remain open outside this module.
