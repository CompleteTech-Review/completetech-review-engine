# Supply snapshot bundle cancellation semantics

`runSupplySnapshotBundle` runs the scanner report branch (`runSupplyPackReports`)
and the Syft SBOM branch (`storeSupplySbom`) concurrently for one admitted
snapshot. Both branches receive the same `AbortSignal`, and cancellation is
cooperative: the bundle reports cancelled outcomes for work that has not yet
crossed its commit boundary, but it cannot undo a write that has already been
acknowledged or started in the storage port.

## Distinction between cancellation and a committed write

- **Before dispatch:** If the signal is already aborted, neither branch calls
  any executor, ingestion or storage port. Every scanner outcome and the SBOM
  outcome are reported as `{ status: 'failed', reason: 'cancelled' }`.
- **Before the Syft executor returns:** When the signal fires while Syft
  execution is still pending, `storeSupplySbom` observes the abort as soon as
  `ports.execute` settles (or rejects) and throws `SupplySbomError('cancelled')`
  without calling `ports.store`. No SBOM bytes are written.
- **After `ports.store` has been invoked (write in flight or acknowledged):**
  `storeSupplySbom` does not pass `AbortSignal` to `ports.store` and does not
  check the signal after the store call begins. Once storage has been invoked,
  an exact matching acknowledgment returns `{ status: 'stored', receipt }` with
  the frozen identity, SHA-256 digest and byte length, even if the signal fired
  while the acknowledgment was in flight or while sibling scanners were still
  running. It never retries or issues a second write.
- **Independent scanner outcomes:** Each scanner checks the signal before
  execution, after execution and before/after ingestion. A scanner that finished
  ingestion before the signal fired retains its `succeeded` outcome, while a
  sibling scanner still in flight returns `{ status: 'failed', reason: 'cancelled' }`
  without calling `ports.ingest`.
- **Admitted snapshot binding:** `runSupplySnapshotBundle` clones the request
  with `structuredClone` before dispatching either branch, and the underlying
  runners copy and freeze snapshot, binding and identity fields. Mutating the
  caller's request object while ports are pending does not alter recorded
  receipts, ingested evidence metadata or the stored SBOM identity.

## Offline test coverage and limits

[supply-bundle-cancellation.test.ts](../../packages/evidence/test/supply-bundle-cancellation.test.ts)
uses deferred synthetic scanner and Syft ports to verify:

1. A stored SBOM followed by scanner cancellation preserves the exact receipt,
   keeps an already-ingested scanner result, marks the pending scanner as
   cancelled, and performs only one storage write.
2. Cancellation before the Syft executor returns prevents any call to
   `ports.store` and leaves all outcomes cancelled without ingestion.
3. Cancellation while a storage acknowledgement is in flight returns the exact
   receipt once the matching acknowledgement resolves, with no second write and
   independent scanner outcomes.
4. Mutating the original request while ports are pending does not rebind any
   recorded receipt, ingestion input or SBOM identity away from the admitted
   snapshot.

Proxy allowlisting, storage implementations, pack selection, live Syft or
scanner processes, durable object storage and authorization boundaries are
unchanged and remain outside these unit tests. Integration owners must verify
real storage durability and cancellation handling when connecting live ports.
