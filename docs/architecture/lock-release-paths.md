# Lock release paths

`compareLockReleasePaths` compares two caller-normalized control-flow snapshots for a single tracked lock acquisition identity. It is an internal offline helper in `@ctr/evidence`: it does not parse application code, infer aliases, execute code, contact GitHub, run a race detector, or establish that a runtime race or deadlock occurred.

## Supported input subset

Each snapshot declares `complete`, `exitEvidenceComplete`, `entryNodeId`, `targetAcquisitionId`, `targetLockId`, `nodes`, and `edges`:

- Nodes carry a unique `nodeId`, a `kind` (`entry`, `step`, `acquire`, `release`, `transfer`, `cleanup`, `return`, `throw`, or `exit`), and a validated `span` (`file`, `startLine`, `startColumn`, `endLine`, `endColumn`).
- Lock operations (`acquire`, `release`, `transfer`, `cleanup`) carry caller-assigned `acquisitionId` and `lockId` values. Nested acquisitions use distinct `acquisitionId` values so an inner release never clears an outer acquisition even when both reference the same `lockId`.
- `transfer` nodes model caller-declared ownership handoffs (`targetOwner`). `cleanup` nodes model explicit `finally` or `defer` cleanup blocks (`cleanupKind`).
- `acquire` nodes may set `conditionalAcquire: true`; only an outgoing `acquire-succeeded` edge takes ownership, while `acquire-failed` leaves the acquisition unheld.
- Edges carry `from`, `to`, and `kind` (`normal`, `early-return`, `exception`, `finally`, `defer`, `acquire-succeeded`, `acquire-failed`, or `loop-back`).
- Inputs are bounded (`500` nodes, `1500` edges, `5000` explored states, `64` witness steps, `256`-character IDs, `512`-character file paths).

## Diagnostics and determinism

The checker runs a breadth-first traversal over `(nodeId, held, ambiguousSeen)` states with outgoing edges sorted by `(to, kind)`. Balanced loops converge without false positives. Output findings and inconclusive entries are sorted deterministically so input array ordering does not affect diagnostics.

A finding is reported only for an exit (`exitNodeId`, `exitKind`) that was covered in `before` and becomes uncovered in `after` for the tracked acquisition identity. Each finding includes the `acquisitionSpan`, `exitSpan`, deduplicated `spans`, a bounded `witness` path (retaining the exit node and setting `witnessTruncated` when shortened), and `evidenceLevel: 'model_inferred'`.

## Evidence limits

- Findings and reports are always labeled `model_inferred`. They reflect only the supplied control-flow observations and never claim runtime execution, detector confirmation, or reproduced races.
- `complete: false` reports `incomplete-snapshot`, and `exitEvidenceComplete: false` reports `incomplete-exit-evidence`; both suppress findings because missing exits cannot be ruled out from partial evidence.
- Lock operations marked `aliasAmbiguous: true` that affect the target acquisition or target lock produce `ambiguous-aliasing` inconclusive entries rather than findings on ambiguous paths.
- Mismatched or missing target acquisitions, dead-end held paths (`unterminated-path`), and graphs exceeding the state bound (`exploration-limit-exceeded`) are reported as inconclusive.
- Malformed or over-limit normalized inputs are rejected with `invalid normalized input`.
