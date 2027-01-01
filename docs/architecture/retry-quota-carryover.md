# Retry quota carryover

`assessRetryQuotaCarryover` replays caller-normalized retry bursts against one
or more independent shared token buckets to determine whether consumption from
an earlier burst causes a shortfall in a later explicitly timed burst.

Each bucket declares a starting balance, maximum capacity ceiling, anchor
timestamp (`startAt`), positive discrete refill tick interval
(`refillInterval`), refill amount per tick (`refillAmount`), and source
coordinates. Each demand declares an `operationId`, `bucketId`, `burstId`,
timestamp (`at`), token amount, and source reference. Times and amounts are
nonnegative safe integers in one caller-selected unit.

## Semantics

At each timestamp `at >= startAt`, the number of elapsed discrete refill ticks
is computed as `floor((at - startAt) / refillInterval)`. Tick refills are
computed in O(1) using `BigInt` arithmetic and capped at `maximumBalance`, so
long idle gaps do not loop or overflow safe-integer arithmetic. Refill tokens
discarded at capacity are recorded via `refillLostAtCapacity` (and
`refillLostTokens` when the count fits within `Number.MAX_SAFE_INTEGER`).

All demands sharing a timestamp in the same bucket are grouped into one
simultaneous batch and summed before comparison with available tokens. The
validator never assigns winners or losers among simultaneous callers. For each
batch, it compares exact demand against both:

- `isolatedAvailableTokens`: balance available if no prior bursts had consumed
  tokens from the bucket.
- `carriedAvailableTokens`: balance remaining after prior bursts and
  intervening discrete refill ticks.

A batch that fits in isolation (`demandTokens <= isolatedAvailableTokens`) but
exceeds the carried balance (`demandTokens > carriedAvailableTokens`) is marked
`exceeds-carryover`. The first such batch per bucket is reported as
`firstCarryoverShortfall`. Exact equality (`demandTokens === carriedAvailableTokens`)
fits with `endingBalance: 0`. Buckets are evaluated independently.

Missing timing (`startAt`, `refillInterval`, demand `at`, demand before
`startAt`, or a single `burstId` split across timestamps) returns `unknown`
with `reason: 'incomplete-timing'`. Missing balances, refill amounts, demand
amounts, or source coordinates (or `initialBalance > maximumBalance`) return
`unknown` with `reason: 'missing-evidence'`. Unsafe simultaneous demand sums
return `unknown` with `reason: 'unsafe-arithmetic'`. Malformed inputs,
duplicate IDs, unknown bucket references, invalid source coordinates,
non-positive `refillInterval`, and inputs exceeding 1,000 buckets or demands
are rejected.

## Limitations and Rollback

This internal module is offline, versioned `static_tool` evidence (`1.0.0`) and
is not registered as a tool or re-exported from the package entrypoint. It does
not predict runtime retries, infer provider limits, schedule requests, assign
winners among concurrent callers, or extrapolate to production failures. The
caller must bind all normalized records to one reviewed revision.

To roll back, remove `packages/evidence/src/retry-quota-carryover.ts`,
`packages/evidence/test/retry-quota-carryover.test.ts`, this document, and
`.changeset/retry-quota-carryover.md`. No public exports, tool registrations, or
persisted state are affected.
