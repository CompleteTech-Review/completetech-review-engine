# Offline queue consumer prefetch review

`reviewQueueConsumerPrefetch` is an internal offline helper in `@ctr/evidence` that compares caller-normalized queue consumer prefetch changes (`before` and `after`) against explicitly supplied in-flight capacity `limits` for one reviewed `headSha`. It is not exported from the package entry point and does not change sandbox execution or publication.

## Supported inputs

Each `before` and `after` entry is keyed by normalized `queue` (`scope` and `name`), `consumer` (`group` and `name`), and `replica` identity, and carries a `revision`, a source `location` (`file` and optional positive safe-integer `line`), `prefetch`, `concurrency`, and `replicas`.

- `prefetch` is `finite` (non-negative safe integer `value`, non-empty `unit`, and explicit `semantics`: `per-consumer`, `per-connection`, `per-channel`, or `unknown`), `unlimited` (with explicit `semantics`), or `unknown`.
- `concurrency` and `replicas` are `finite` (non-negative safe integer `value`) or `unknown`.
- Each limit is keyed by the same `queue`, `consumer`, and `replica` identity and supplies `maximum` (`value` as a non-negative safe integer and non-empty `unit`).

All arrays are bounded to 1,000 entries, object keys are validated strictly, and duplicate identities within `before`, `after`, or `limits` are rejected. Entries in `before` must share one revision, entries in `after` and `limits` must share one revision, and finite prefetch units must match the corresponding limit unit.

## Comparison and evidence

A derived maximum in-flight count (`prefetch * concurrency * replicas`) is computed using exact `BigInt` arithmetic only when `prefetch` is `finite` with explicit `per-consumer` semantics and both `concurrency` and `replicas` are `finite`. Values above `Number.MAX_SAFE_INTEGER` are preserved as `{ kind: 'overflow', exact: '<decimal>' }` and compared without precision loss. Derived maxima equal to the supplied limit are accepted without an observation.

- `capacity-newly-exceeded`: `after` exceeds the limit and the comparable `before` baseline was at or below it (including when `replicas` increase with unchanged `prefetch`).
- `capacity-already-exceeded`: both comparable `before` and `after` exceed the limit.
- `capacity-exceeded-unverified`: `after` exceeds the limit, but `before` is missing or not comparable.
- `unlimited-prefetch`: `after` declares `unlimited` prefetch (kept distinct from `unknown`).
- `non-comparable-semantics`: `after` declares finite prefetch with semantics other than `per-consumer`; no broker default is assumed.
- `incomplete-topology`: `after` has unknown `concurrency` or `replicas`.
- `observation-missing`: a consumer entry, its prefetch value, or its declared limit is missing.

Observations are deterministically ordered, include the relevant inputs and derived maximum (plus `beforeDerivedMaximum` when present), preserve the source location, identity, revision, and `headSha`, and carry `model_inferred` evidence.

## Limits

This helper only compares caller-supplied normalized records offline. It does not parse manifests, inspect a live queue or broker, choose broker defaults, estimate backlog or throughput, or run load tests. The caller must authorize and bind normalized inputs, identities, revisions, and source locations to the reviewed head. No finding or absence of a finding proves runtime capacity or workload behavior.
