# View repair input isolation

`scripts/reconciler_view_repair.py` pins the approved registry's observable
view settings and the `RepairAuthorization` fields once before invoking any
injected callback (`read_inventory` or `apply_setting`). This keeps the entire
offline repair bound to the exact inputs present at entry, including when
invoked through `scripts/reconciler_paged_view_repair.py`.

## Snapshot boundary

Before the first callback runs, `repair_view_setting`:

- Copies `authorization`'s scalar fields (`authorization_id`, `authorized_by`,
  `view_name`, `field`, `observed_at`, `max_age_seconds`) into local bindings.
- Validates and deep-copies every observable setting in the registry
  (`OBSERVABLE_FIELDS`) plus each view's `name` into a fresh `registry_snapshot`
  using the same strict JSON value model as `planning_view_drift` (`None`,
  `str`, `bool`, `int`, finite `float`, `list`, and `dict` with string keys,
  rejecting cycles and excessive nesting at `MAX_SETTING_DEPTH`). Non-observable
  metadata on the registry or views is not copied into the snapshot.
- Rejects duplicate view names and invalid observable settings in the registry
  with `status='denied'`, `reason='invalid_registry'` before calling any port.
- Validates and deep-copies `authorization.expected_value` and
  `authorization.prior_observed_value` under the same strict JSON model,
  rejecting invalid values (including cycles, non-finite numbers, and
  non-string dict keys) with `status='denied'`, `reason='invalid_value'` before
  calling any port.

## Callback contract

Once captured, the original `registry` and `authorization` objects are never
read again during the repair:

- `compare_views` receives `registry_snapshot` for both pre-write drift
  detection and post-write confirmation.
- `apply_setting` receives independent deep copies of the pinned
  `previous_value` and `new_value`. In-place mutation of those arguments by
  the writer cannot affect confirmation, preservation checks, or the receipt.
- Mutations to the caller's `registry` or nested `authorization` values during
  the initial inventory read, `apply_setting`, or read-back cannot widen the
  authorized change, cause a hijacked write to verify, or mask unrelated drift.
- The verified receipt is built from deep copies of the pinned `previous_value`
  and `new_value` along with the pinned authorization metadata.

Freshness checks (`_is_fresh` against `now`, `observed_at`, and
`max_age_seconds`, plus monotonic read-back timestamp validation) are
unchanged.

## Offline limits

This contract covers in-memory input isolation across injected local callbacks
only. It does not enable real GitHub Project v2 writes, live App credentials,
server-side atomicity, or durable audit storage. Those remain open outside
this module.
