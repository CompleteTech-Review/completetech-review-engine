# Offline queue batch acknowledgement window

`reviewQueueBatchAckWindow` compares per-message acknowledgement with
end-of-batch acknowledgement for one sequential consumer processing an explicit,
caller-normalized batch of messages. Queue and consumer policies must share the
same scope and revision; message identifiers must be unique within the batch.

## Model and assumptions

- Messages execute strictly sequentially in batch order (`position` is 1-based).
- No concurrent execution is modeled.
- No implicit visibility renewal or lease extension is modeled.
- Durations use non-negative safe integer values and the explicit units
  `milliseconds`, `seconds`, or `minutes`, converted to milliseconds with exact
  `BigInt` arithmetic and serialized as decimal strings.
- A message's **completion offset** is the sum of processing bounds for all
  messages from position `1` through its own position.
- The **end-of-batch acknowledgement offset** is the sum of processing bounds
  across the entire batch.
- Exact equality fits; only an offset strictly greater than the remaining
  visibility window is treated as an overrun.

## Observation codes

- `fits-end-of-batch`: the message fits both at individual completion and at
  end-of-batch acknowledgement.
- `risks-expiry-before-batch-ack`: the message fits at individual completion,
  but end-of-batch acknowledgement exceeds its remaining visibility window while
  later items run.
- `late-at-completion`: the message already exceeds its remaining visibility
  window at its own completion offset.
- `batch-ack-offset-unknown`: the message fits at individual completion, but a
  later message has a missing processing bound so the end-of-batch
  acknowledgement offset cannot be computed.
- `processing-bound-missing`: this message or an earlier message has a missing
  processing bound, so its completion offset and the end-of-batch
  acknowledgement offset cannot be computed.

Missing processing bounds are never treated as zero. When a missing bound
appears at position `k`, completion offsets are omitted for positions `k`
onward, and the end-of-batch acknowledgement offset is omitted for every message
in the batch. A message before `k` that already exceeds its remaining visibility
window at individual completion is still reported as `late-at-completion`.

## Limits

Results carry `model_inferred` evidence and safe source coordinates. They
describe supplied configuration and batch inputs, not observed expiries,
redeliveries, or live broker traffic. The helper is bounded (`<= 1000` messages)
and deterministic; it does not infer broker defaults, renew leases, inspect
concurrent workers, or verify that a consumer matches the supplied policies.

Focused behavior is covered by
`packages/evidence/test/queue-batch-ack-window.test.ts`.
