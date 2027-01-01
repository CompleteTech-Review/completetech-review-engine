# Lock condition broadcast routing

`packages/evidence/src/lock-condition-broadcast-routing.ts` compares
caller-normalized before and after inventories of condition waits, transitions,
and notifications (`signal` or `broadcast`). It detects changes that route a
condition notification to a different waiting population (including another
condition sharing the same mutex) or remove the notification while the
previously covered transition still occurs for the same predicate.

## Scope and semantics

- Inputs use caller-supplied canonical `lockId`, `conditionId`, `predicateId`,
  and `transitionId` values with relative source locations.
- Explicit condition renames can be declared with `conditionCorrespondence`
  (`beforeConditionId` to `afterConditionId`, validated as a bijection).
- Diagnostics are emitted only when both `before.complete` and `after.complete`
  are `true`. Partial control-flow inventories return `status: 'inconclusive'`.
- Each finding preserves `waitLocation`, `beforeNotificationLocations`, and
  `changedNotifications` (with each changed notification's source location),
  and distinguishes `routed-to-other-condition-same-lock`,
  `routed-to-other-condition`, and `notification-removed`.
- All reports and diagnostics stay at `evidenceLevel: 'model_inferred'` with
  `provenHang: false`. Loss of a matching notification is not a proven hang or
  deadlock, and this internal module does not inspect source code or execute
  concurrent programs.

## Verification

Run the focused unit suite from the repository root with Node 24 and
dependencies installed:

```sh
pnpm --filter @ctr/evidence exec vitest run test/lock-condition-broadcast-routing.test.ts --maxWorkers=1
```
