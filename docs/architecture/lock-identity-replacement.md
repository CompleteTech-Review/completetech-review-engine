# Lock identity replacement check

`compareLockIdentityReplacements` is an internal, bounded Tier 0 helper in
`@ctr/evidence`. It compares caller-normalized `before` and `after` snapshots
of critical-section accesses to shared state using explicit lock instance
identities and lifetimes.

## Supported subset

Each access carries:

- a stable `accessId` linking the same access site across snapshots,
- a caller-normalized `stateId` identifying the shared state,
- a `mode` of `'read'` or `'write'`,
- a `location` (`file`, `line`, `column`) preserved in findings, and
- explicit `locks` entries with `{ instanceId, lifetime }` where `lifetime` is
  `'shared'`, `'per-call'`, or `'unknown'`.

A finding is reported when all of the following hold for a pair of accesses in
the same `stateId`:

- both accesses exist in `before` and `after` with the same `stateId`,
- at least one access in `after` is a `'write'` (read-only pairs are ignored),
- both accesses in `after` still hold at least one lock,
- the pair shared at least one `'shared'` lock instance in `before`,
- the pair has no common `'shared'` lock instance in `after`, and
- at least one access in `after` holds a `'per-call'` lock instance.

Preserving another common `'shared'` guard suppresses the finding even if a
different lock becomes `'per-call'` or `'unknown'`. Pairs that drop all locks
are out of scope for this helper (covered separately by
`shared-state-lock-coverage`).

## Inconclusive cases and bounds

- Incomplete snapshots suppress pair findings and report
  `reason: 'incomplete-snapshot'`.
- Pairs with no remaining common `'shared'` guard and any involved lock marked
  `lifetime: 'unknown'` are marked `reason: 'unknown-aliasing'`.
- Exact duplicate accesses and duplicate locks within an access are
  deduplicated; conflicting duplicate `accessId` entries are rejected.
- Inputs, pair generation, and outputs are bounded (`1,000` accesses per
  snapshot, `64` locks per access, `20,000` candidate pairs, `500` findings,
  `500` inconclusive entries). Exceeding input or pair-generation limits throws
  `NormalizationError('size_limit')`. Output truncation sets `truncated: true`.

## Non-claims

This helper uses local caller-normalized data only. It does not parse source
code, infer aliases, contact GitHub, execute a race detector, or claim that a
runtime race occurred or cannot occur. All findings and reports remain
`model_inferred`.
