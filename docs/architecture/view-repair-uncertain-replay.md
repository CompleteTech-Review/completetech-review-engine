# View repair uncertain replay

`scripts/tests/test_view_repair_uncertain_replay.py` exercises recovery when a
narrow paginated repair through `repair_paged_view_setting` may have applied
without producing a verified receipt. The tests reuse the existing
confirmation rules unchanged, perform no automatic retries, and contact no
external services.

## Uncertain outcome modes

Using a stateful multi-page local reader (three pages with unmanaged settings
placed across page boundaries) and an injected apply callback, the suite covers
three uncertain initial outcomes:

- **Mutate then raise**: the callback updates the target setting and raises an
  error, returning `failed_apply` with no receipt.
- **Raise before mutation**: the callback raises without mutating the store,
  returning `failed_apply` with no receipt.
- **Succeed with unavailable readback page**: the callback succeeds, then a
  readback page (either the first page or a later paginated page) raises,
  returning `failed_confirmation` with `readback_incomplete` and no receipt.

## Convergence vs. confirmed attribution

On the next invocation, the caller supplies fresh complete pre-write and
read-back observations and a valid authorization. Three outcomes distinguish
current state convergence from confirmed attribution:

1. **Already aligned**: if the target now matches the registry (for example,
   after mutate-then-raise or an unavailable readback), `repair_paged_view_setting`
   returns `already_aligned` with `applied: false` and `receipt: null`. No
   second apply runs, and the earlier uncertain attempt is **not** retroactively
   verified. The state has converged, but attribution to the uncertain attempt
   remains unconfirmed.
2. **Prior value remains**: if the authorized prior value is still observed,
   the adapter performs exactly one authorized repair and returns `verified`
   with a receipt bound to the new invocation's authorization and observation
   timestamps.
3. **Third value observed**: if an external actor changed the target to a third
   value, the old authorization fails with `denied` and
   `drift_since_authorization`, emitting no receipt and performing no write.

In every case, unrelated views and unmanaged settings across page boundaries
must remain unchanged. Reordered read-back pages are accepted when the full
view snapshot matches the expected post-repair state.

## Remaining limits

These tests cover only the offline Python adapter and synthetic local page
reader. Live GitHub Project v2 transport, atomic conditional writes, and
durable append-only audit storage remain open under `#245` and `#243`.
