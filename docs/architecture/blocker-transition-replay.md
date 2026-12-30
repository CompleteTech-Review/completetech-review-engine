# Blocker Transition Replay (Offline Evidence)

## Purpose

This note records offline replay evidence for the existing `ctr_plan.sync_manifest`
path when blockers close, stay closed across replays, absorb unrelated edits,
reopen, or resolve to an unknown state.

The test suite in
[`scripts/tests/test_blocker_transition_replay.py`](../../scripts/tests/test_blocker_transition_replay.py)
reuses the in-memory `FakeGitHubClient` pattern from
[`scripts/tests/test_ctr_plan.py`](../../scripts/tests/test_ctr_plan.py) with no
network calls, no webhook receiver, no read-back transport, and no changes to
the approved manifest.

## Fixture topology

| Key      | Issue | Role                               | Blockers             | Manual label kept |
| -------- | ----- | ---------------------------------- | -------------------- | ----------------- |
| `CTR-B1` | #100  | Shared blocker                     | none                 | —                 |
| `CTR-B2` | #101  | Second blocker (one dependent)     | none                 | —                 |
| `CTR-D1` | #201  | Dependent of shared blocker only   | `CTR-B1`             | `triage:manual`   |
| `CTR-D2` | #202  | Dependent of both blockers         | `CTR-B1`, `CTR-B2`   | `handoff:owner`   |
| `CTR-U1` | #300  | Unrelated unblocked issue          | none                 | `review:keep`     |

## Observed transitions

1. **Baseline sweep (`CTR-B1` open, `CTR-B2` open):** all 5 items match desired
   state; `written = 0`, `changes_needed = 0`, zero mutation calls.
2. **Close `CTR-B1`:** 5 writes applied, `errors = 0`, `uncertain = 0`,
   `skipped_closed = 1`:
   - `CTR-D1`: `Status` `Backlog` -> `Ready`, `Readiness` `Blocked` -> `Ready`,
     `Readiness Note` cleared (`""`), mirror label swapped `status:backlog` ->
     `status:ready`, `priority:p0` and `triage:manual` preserved.
   - `CTR-D2`: stays `Backlog` / `Blocked`, `Readiness Note` updated to
     `Blocked by {CTR-B2}` (remaining blocker retained), mirror labels unchanged,
     `handoff:owner` preserved.
   - `CTR-U1`: no writes, `review:keep` preserved.
3. **Replay sweep on unchanged closed inventory:** `written = 0`,
   `changes_needed = 0`, `skipped_identical = 4`, zero mutation calls.
4. **Unrelated edits:** adding `notes:human-edit` and body text to `CTR-U1` plus
   an unrelated non-manifest issue (#999) produces `written = 0`,
   `changes_needed = 0`, zero mutation calls, and preserves the manual labels.
5. **Reopen `CTR-B1`:** 5 writes applied:
   - `CTR-D1`: `Status` `Ready` -> `Backlog`, `Readiness` `Ready` -> `Blocked`,
     `Readiness Note` restored to `Blocked by {CTR-B1}`, mirror label swapped
     `status:ready` -> `status:backlog`, `triage:manual` preserved.
   - `CTR-D2`: stays `Backlog` / `Blocked`, `Readiness Note` restored to
     `Blocked by {CTR-B1}, {CTR-B2}` in `blocked_by` order, `handoff:owner`
     preserved.
6. **Replay sweep after reopen:** `written = 0`, `changes_needed = 0`,
   `skipped_identical = 5`, zero mutation calls.

## Unknown blocker fail-closed cases

- **Missing shared blocker (`CTR-B1` absent from inventory):** both `CTR-D1` and
  `CTR-D2` are reported as `uncertain` (`blocker state unknown: CTR-B1`) with
  `written = 0` and no promotion; `CTR-U1` stays `Ready`.
- **Closed shared blocker + missing second blocker (`CTR-B2` absent):**
  `CTR-D1` promotes to `Ready`, while `CTR-D2` is reported as `uncertain`
  (`blocker state unknown: CTR-B2`) with no writes and no promotion.
- **Ambiguous shared blocker marker (two issues claim `CTR-B1`):** `CTR-B1`,
  `CTR-D1`, and `CTR-D2` are reported as `uncertain` with `written = 0` and no
  promotion.

## Verification

Run the new replay unittest alone:

```bash
python3 -B -m unittest scripts/tests/test_blocker_transition_replay.py
```

## Limits and open work

This evidence is strictly offline against the in-memory `FakeGitHubClient`. It
does not implement or verify:

- A webhook receiver or deduplication store
- Live GitHub REST/GraphQL transport or read-back audit receipts
- Live Planning Reconciler GitHub App registration or Project v2 writes
- Any change to `planning/manifest.yaml`
