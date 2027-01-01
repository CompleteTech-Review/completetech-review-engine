# Queue redrive message size fit

`reviewQueueRedriveMessageSizeFit` is an internal, bounded offline helper in
`@ctr/evidence` (`packages/evidence/src/queue-redrive-message-size-fit.ts`). It
checks whether each declared dead-letter destination can accept the largest
message permitted by its source queue plus caller-specified forwarding overhead,
reusing `reviewQueueMessageSize` for compatible representations.

## Supported subset and contract

- `headSha` is a 40-character lowercase hexadecimal commit SHA. Every queue and
  redrive binding entry must share the same non-empty revision.
- Each queue declaration carries an exact `{ scope, name }` identity, source
  `location`, `maximum` byte limit (`bytes`, `KiB`, `MiB`, `GiB`, or explicit
  `unknown`), and payload `representation` (non-empty string or `unknown`).
  Repeated queue names in different scopes remain distinct.
- Each redrive binding connects one `source` queue identity to one `destination`
  queue identity with a source `location` and explicit `forwardingOverhead`
  (known byte amount or `unknown`). Multiple source queues may share the same
  destination and are evaluated independently.
- Duplicate queue definitions, duplicate redrive bindings for the same source
  queue, mixed revisions, unsupported or inherited byte units, and unsafe
  arithmetic (any converted byte value or `source + forwardingOverhead`
  exceeding `Number.MAX_SAFE_INTEGER`) are rejected. Inputs are capped at 1,000
  queues and 1,000 bindings.
- For compatible representations with known limits and forwarding overhead, the
  helper delegates comparison to `reviewQueueMessageSize`, passing the source
  maximum as the producer maximum and `forwardingOverhead` as the destination
  stage overhead so overhead is counted exactly once.
- Exact equality is accepted with no observation. A strictly larger required size
  reports `destination-size-exceeded` with `evidenceLevel: 'model_inferred'`,
  both queue locations, the binding location, and the exact `byteDeficit`.
- Missing source or destination queue declarations, absent limits, unknown
  representations, unknown forwarding overhead, and differing representations
  produce `unresolved` observations with distinct reasons rather than a mismatch
  claim (`unresolved-source`, `unresolved-target`, `unknown-limit`,
  `unknown-representation`, `unknown-overhead`, `different-representation`).
- Observations are sorted deterministically and caller inputs are not mutated.

## Limitations and non-claims

- Every result carries `evidenceLevel: 'model_inferred'`.
- This is an offline comparison of caller-supplied normalized declarations. It
  does not parse broker configs, assume broker defaults, inspect payloads,
  transfer messages, or infer observed message drops.
- The helper does not verify that caller-supplied forwarding overhead or
  representations match runtime broker behavior.
- The module is internal and standalone; it is not exported from the package
  entrypoint.
