# Learned suppression UTC offset boundaries

This note records the deterministic verification of `matchLearnedSuppression` and
`createLearnedSuppression` when feedback capture, activation, revocation, and
evaluation timestamps use mixed UTC offsets. It relates to the offline decision
support documented in [learned-suppressions.md](learned-suppressions.md).

## What was checked

`packages/core/test/suppression-offset-boundaries.test.ts` builds rules from
schema-validated `CapturedFeedbackSignal` inputs (`thumbs_down`, `dismiss`, and
`false_positive`) and compares every match result against an independent integer
millisecond timeline (`startsAtMs <= atMs < expiresAtMs` and, when present,
`atMs < revokedAtMs`):

- Year-boundary crossings (`2025-12-31` / `2026-01-01`) with fields formatted in
  `+14:00`, `-12:00`, and `+05:30`, evaluated across `Z`, `+00:00`, `-00:00`,
  `-12:00`, `-05:00`, `-03:30`, `+02:00`, `+05:30`, `+05:45`, `+09:00`, and
  `+14:00`.
- Leap-day crossings (`2024-02-28` / `2024-02-29` / `2024-03-01`) across mixed
  offsets.
- Equivalent instants written with different offsets and fractional-second
  lengths (0, 1, 2, or 3 digits).
- Half-open expiry boundaries at `expiresAtMs - 1` (matches) and `expiresAtMs`
  (returns `null`).
- Revocation exactly at activation (accepted, returns `null` at every instant),
  one millisecond before activation (rejected), and mid-window (stops matching
  at the exact millisecond).
- An earlier feedback instant that sorts later as text (`+05:30` vs `Z`) is
  accepted, while a 1 ms later feedback instant that sorts earlier as text
  (`-05:00` vs `Z`) is rejected.
- Two adjacent rules with different `auditEventId` values switching atomically
  at the exact boundary with no gap and no overlap, while a near-match on a
  different `repositoryId` returns `null`.
- Non-rejection feedback (`override`, `thumbs_up`) remains rejected across
  offsets.

## Result

No timestamp inconsistency was demonstrated in
`packages/core/src/learned-suppression.ts`. Because the primitive validates all
timestamps with `z.string().datetime({ offset: true })`, rejects precision
beyond milliseconds, and compares epoch values returned by `Date.parse`, no
production code change was required and no changeset was added.

Policy, storage, and signal polarity remain unchanged.
