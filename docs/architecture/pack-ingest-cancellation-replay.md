# Tool pack ingestion cancellation and replay

`packages/evidence/test/pack-ingest-cancellation-replay.test.ts` runs
`runToolPackReport` with a successful synthetic SARIF executor and the real
`createEvidenceRuntime`. Its metadata map, immutable object map, and AES-GCM key
service follow the local storage fixture in
`packages/evidence/test/pipeline-pack-storage.test.ts`. Three explicit promises
pause the chosen storage operation so cancellation timing is deterministic.

The cases cancel while reservation is pending, while conditional object creation
is pending, and after metadata completion has committed but before it returns.
They check that the runner reports cancellation, that the same `AbortSignal`
reaches storage, and that only effects completed by that point are present.
The paused reservation completes after cancellation is requested, leaving a
pending row but no object. A completed object write leaves a pending reservation
and an object. Cancellation during completion leaves
a ready metadata row and its object, even though the caller receives a cancelled
runner result.

Each case replays the same report under the same binding. The runtime completes
the pending reservation and object, or verifies and returns the already ready
artifact, according to its existing idempotency rules. A second tool with an
independent binding succeeds alongside the replay. No runtime behavior is
changed.

This establishes offline cancellation timing, signal forwarding, observable
storage effects, same-binding replay, and sibling success with local doubles. It
does not exercise deployed metadata or object storage, external key management,
or cancellation behavior of a live sandbox or storage provider.
