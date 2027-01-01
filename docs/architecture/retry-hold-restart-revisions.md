# Retry hold restart across deliberate body revisions

This test note documents the synthetic offline timeline verified in
`packages/review/test/retry-hold-restart-revisions.test.ts`. It exercises
`bindRetryAfterDelay` and `planReviewRetryWithDelay` together while persisting
only plain JSON observations and holds (`JSON.parse(JSON.stringify(...))`)
between decisions.

## Timeline

| Time (ms) | Step                                | Key continuity                                 | Outcome                                                     | Dispatches |
| --------- | ----------------------------------- | ---------------------------------------------- | ----------------------------------------------------------- | ---------- |
| `10_000`  | Initial accepted review             | `reviewKey`, `writeKey0`, `reviewId: 501`      | `return-receipt` (no write)                                 | `0`        |
| `20_000`  | Revision 1 delay `20s`              | `reviewKey`, `writeKey1`                       | Hold anchored at `20_000`, deadline `40_000`                | `0`        |
| `15_000`  | Out-of-order delay `10s` (`25_000`) | `reviewKey`, `writeKey1`                       | Hold unchanged: deadline stays `40_000`                     | `0`        |
| `25_000`  | Overlapping delay `'10'` (`35_000`) | `reviewKey`, `writeKey1`                       | Hold unchanged: deadline stays `40_000`                     | `0`        |
| `30_000`  | Equal deadline `10s` (`40_000`)     | `reviewKey`, `writeKey1`                       | Hold unchanged: anchor stays `20_000`                       | `0`        |
| `22_000`  | Longer delay `'30'` (`52_000`)      | `reviewKey`, `writeKey1`                       | Hold extended to `52_000`, anchor `22_000`                  | `0`        |
| `28_000`  | Shorter delay `20s` (`48_000`)      | `reviewKey`, `writeKey1`                       | Hold unchanged: deadline stays `52_000`                     | `0`        |
| `51_999`  | Confirmed absence before expiry     | `reviewKey`, `writeKey1` -> `501`              | `defer` (`retry-after`)                                     | `0`        |
| `52_000`  | `pending` at expiry                 | `reviewKey`, `writeKey1` -> `501`              | `reconcile` (no dispatch)                                   | `0`        |
| `52_000`  | `unknown` at expiry                 | `reviewKey`, `writeKey1` -> `501`              | `defer` (`uncertain`, no dispatch)                          | `0`        |
| `52_000`  | Confirmed absence at expiry         | `reviewKey`, `writeKey1` -> `501`              | `update` targeting `reviewId: 501`                          | `1`        |
| `53_000`  | Timeout / lost ack (`unknown`)      | `reviewKey`, `writeKey1` -> `501`              | `defer` (`uncertain`, no dispatch)                          | `1`        |
| `53_500`  | Still reconciling (`pending`)       | `reviewKey`, `writeKey1` -> `501`              | `reconcile` (no dispatch)                                   | `1`        |
| `54_000`  | Eventual `accepted` confirmation    | `reviewKey`, `writeKey1` -> `501`              | `return-receipt` with `bodyDigest1`                         | `1`        |
| `55_000`  | Receipt replay (`completed`)        | `reviewKey`, `writeKey1` -> `501`              | `return-receipt` (no dispatch)                              | `1`        |
| `60_000`  | Revision 2 with revision 1 hold     | `reviewKey`, `writeKey2` with `writeKey1` hold | Refused (`Invalid or mismatched Retry-After delay binding`) | `1`        |

## Additional boundary checks

- Reusing `writeKey1` as both `writeKey` and `previousWriteKey` is refused.
- Merging a hold from another `reviewKey` is refused.
- An unconfirmed `absent` observation (`independentlyConfirmed: false`) at expiry
  is refused without dispatch.
- An `accepted` confirmation targeting a different `reviewId` fails closed.
- Binding a fresh hold to `writeKey2` succeeds and permits only an `update` to
  the original `reviewId: 501`.

## Limits

This test uses synthetic inputs, an injected clock and JSON round-trip helpers
only. It does not exercise durable storage, HTTP transport, live GitHub
reconciliation, token buckets or automatic retry loops. Those remain open for
publisher integration in #402 and #403.
