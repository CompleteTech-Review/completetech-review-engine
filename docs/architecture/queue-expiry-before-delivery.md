# Offline queue expiry-before-delivery review

`reviewQueueExpiryBeforeDelivery` is an internal offline helper in `@ctr/evidence` that evaluates whether a queue's configured initial delivery delay consumes its entire configured retention period for one reviewed `headSha`. It is not exported from the package entry point, makes no broker calls, and does not change sandbox execution or publication.

## Input assumptions

The caller supplies `{ headSha, queues }`:

- `headSha`: 40-character lowercase hexadecimal commit SHA.
- `queues`: array of at most 1,000 normalized queue entries. Every entry carries:
  - `queue`: `{ scope, name }` (non-empty trimmed strings up to 512 characters). Duplicate `(scope, name)` pairs are rejected; same-name queues in different scopes remain distinct.
  - `revision`: non-empty trimmed string up to 256 characters. All entries in one call must share the same revision.
  - `semantics` (optional): `{ retentionStartsAt, onExpiry }`, where `retentionStartsAt` is `enqueue`, `first-delivery`, or `unknown`, and `onExpiry` is `prevents-delivery`, `dead-letter`, `log-only`, or `unknown`.
  - `retention` (optional): `finite` (with `duration` and `location`), `unbounded` (with `location`), or `unknown` (with optional `location`).
  - `deliveryDelay` (optional): `finite` (with `duration` and `location`) or `unknown` (with optional `location`).
- Each `duration` has a non-negative safe integer `value` and an explicit `unit` in `{ ns, us, ms, s, m, h, d }`.
- Each `location` has a non-empty `file` (up to 1,024 characters) and an optional positive safe-integer `line`.

Object keys are validated strictly following the `queue-consumer-prefetch` validation conventions.

## Normalization and classification

Durations are converted to exact `BigInt` nanoseconds (`ns=1`, `us=1e3`, `ms=1e6`, `s=1e9`, `m=60e9`, `h=3.6e12`, `d=86.4e12`) and compared without floating-point precision loss. Values or differences above `Number.MAX_SAFE_INTEGER` are preserved as overflow objects with exact decimal strings.

Each entry yields one observation with `queue`, `revision`, `headSha`, `evidenceLevel: 'model_inferred'`, preserved `locations` (`retention` and `deliveryDelay`), inputs, and `remainingWindow`:

- `incomplete-settings`: any of `semantics`, `retention`, or `deliveryDelay` is omitted.
- `unsupported-expiry-semantics`: semantics do not explicitly declare both `retentionStartsAt: 'enqueue'` and `onExpiry: 'prevents-delivery'`.
- `unbounded-retention`: `retention` is explicitly declared `unbounded`.
- `unknown-duration`: `retention` or `deliveryDelay` is explicitly declared `unknown`.
- `window-positive`: both durations are finite under supported semantics and `retention > deliveryDelay` (positive remaining time).
- `window-exhausted`: both durations are finite under supported semantics and `deliveryDelay >= retention` (zero remaining time or positive excess).

Observations are sorted deterministically by `(queue.scope, queue.name, code)`.

## Limits

This helper evaluates caller-supplied configuration records offline. It does not inspect live brokers, infer broker defaults, parse deployment manifests, or observe runtime message loss. The caller must authorize and bind normalized inputs, semantics, revisions, and source locations to the reviewed head. No finding or absence of a finding proves observed message loss or delivery behavior in production.
