# Check-annotation ingestion cancellation contract

`ingestCheckAnnotations` honors its optional `AbortSignal` even when an injected `CheckAnnotationReader` ignores the signal and resolves normally.

## Cancellation checkpoints

The collector checks `signal.aborted` and throws `signal.reason` (falling back to a `DOMException` named `AbortError` when `reason` is undefined) at these points:

1. **Before input capture and before requesting the first run** — a pre-aborted call rejects without reading any check run or calling `toolProvenance`.
2. **Immediately after each awaited `readAnnotations` resolution** — if the signal aborted while the read was in flight, the collector rejects without running provenance lookup, detaching annotations, starting later reads, or returning partial results.
3. **Immediately after each `toolProvenance` lookup** — if cancellation occurred synchronously during provenance lookup, the collector rejects without appending the run, starting later reads, or reconciling a partial subset.
4. **Before and after reconciling the snapshot** — a cancelled collection never returns a reconciled snapshot or exposes a countable subset.

## Preserved contracts

- The `AbortSignal` continues to be forwarded to `reader.readAnnotations(id, headSha, signal)`.
- Normal scope, `appId`, `checkRunId`, annotation byte/count limits, and `toolProvenance` validation are unchanged.
- Upload overlap handling stays conservative: overlapping runs remain unresolved unless every upload attests the exact `(appId, checkRunId)` pair as unrelated, and indistinguishable eligible diagnostics stay unresolved.
- Synchronous `reconcileCheckAnnotations`, GitHub adapters, and upload formats are unchanged.

## Offline test coverage

`packages/evidence/test/annotation-cancelled-read.test.ts` uses deferred local readers that ignore `signal` to cover:

- pre-abort before the first read or provenance lookup;
- abort during a middle read (no subsequent read dispatched);
- abort during the final read (no reconciled snapshot returned);
- cancellation during synchronous `toolProvenance` lookup (no later read dispatched);
- an uncancelled control with overlapping uploaded evidence and an unrelated attributed annotation.

## Open limits

Check-run discovery, authoritative complete snapshot assembly, persistence, decision-consumer wiring, and live GitHub verification remain outside `@ctr/evidence` and require maintainer decisions in the owning callers (see `docs/architecture/check-annotation-reconciliation.md`).
