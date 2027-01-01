# Concurrent tool pack pin conflicts

`pack-concurrent-pin-conflict.test.ts` exercises two `runToolPackReport` calls
against one artifact binding through `createEvidenceRuntime`. The executor
returns identical SARIF bytes for both calls; only `configurationRef` differs,
so the normalized report content is held constant while the declared receipt
identity changes. The test reverses invocation order to exercise each pin as the
first reservation.

The local metadata double models an atomic first-writer reservation: the first
claim stores its plaintext digest, byte count, and expiry, and subsequent claims
must match those fields or receive a conflict. The object double models atomic
conditional creation: an existing key cannot be overwritten. It also returns
copies on reads. These are simulated store guarantees, not evidence about the
production metadata or object storage adapters.

For different pins, the losing invocation rejects with `conflict`; the ready
artifact downloads with the winner's receipt, and retrying the winner returns
the stored artifact without another object creation. A same-pin concurrent
control confirms both invocations can reuse the artifact. The runtime is closed
at test end; no production executor activation, storage implementation, cache
key, or schema behavior is changed or verified here.
