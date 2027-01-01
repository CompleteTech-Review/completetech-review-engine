# Queue redrive hop budget

`@ctr/evidence` provides an internal, offline helper
`assessQueueRedriveHopBudget` in
`packages/evidence/src/queue-redrive-hop-budget.ts` for checking a configured
finite queue redrive chain against an explicitly supplied end-to-end processing
deadline.

## Evaluation contract

- Input consists of normalized `queues` (with source coordinates, maximum
  delivery counts, per-delivery processing allowances, explicit retry delays
  between deliveries, and outgoing `redriveTargets` links with explicit
  `transferDelayMs`) and `chains` (each naming an `entryQueueId`, source
  coordinates, and an explicit `deadlineMs`).
- Each chain walks its own single resolved route from `entryQueueId` using a
  per-chain visited set, so independent chains can share downstream queues
  without triggering false cycles or cross-chain budget interference.
- For each hop:
  - `hopDurationMs = maxDeliveries * processingAllowanceMs + (maxDeliveries - 1) * retryDelayMs`
  - When `maxDeliveries === 1`, an omitted `retryDelayMs` contributes `0`
    milliseconds (no retry interval exists); an explicitly provided invalid
    value still yields `missing-timing-evidence`.
  - When `maxDeliveries > 1`, `retryDelayMs` must be an explicit non-negative
    safe integer.
  - Entering a downstream hop adds the link's explicit `transferDelayMs` to the
    running cumulative total before adding that hop's duration.
- Exact equality (`totalWorstCaseMs === deadlineMs`) reports
  `within-deadline` with `exactMatch: true`, `headroomMs: 0`, `excessMs: 0`,
  and `firstExceedingHop: null`.
- When `totalWorstCaseMs > deadlineMs`, the check reports `exceeds-deadline` and
  records `firstExceedingHop` (1-indexed hop index, queue id, cumulative
  duration, and excess above the deadline).
- Unverifiable or non-linear chains are reported as `inconclusive` rather than
  as measured excess, with distinct reasons:
  - `missing-timing-evidence`: missing or invalid deadline, delivery count,
    processing allowance, required retry delay, or link transfer delay.
  - `unresolved-queue`: entry queue or link target is absent from `queues`.
  - `branching-route`: a queue on the chain has more than one outgoing redrive
    target.
  - `cycle-detected`: a link revisits a queue already on the current chain's
    route.
  - `unsafe-arithmetic`: any intermediate or total `BigInt` value exceeds
    `Number.MAX_SAFE_INTEGER`.
- Structural violations (malformed records, duplicate `queueId` entries,
  invalid identifiers, unsafe paths, non-positive line numbers, or collections
  above 1,000 items) throw `invalid normalized input`. Caller inputs are never
  mutated, source coordinates are copied, and checks are sorted
  deterministically.

## Limits and non-claims

- Every result and check carries `evidenceLevel: 'model_inferred'`. It reflects
  configured worst-case allowances only, not measured latency, delivery
  execution, load tests, or live broker behavior.
- Global cycle discovery, queue retention window checks, and provider/broker
  defaults are outside scope.
- The module is standalone and internal; it is not added to package exports,
  external tools, or publication workflows.
