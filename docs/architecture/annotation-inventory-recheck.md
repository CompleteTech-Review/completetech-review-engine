# Check-annotation inventory recheck

`ingestCheckAnnotationsWithInventoryRecheck` is an internal wrapper around `ingestCheckAnnotations` that guards the interval while sequential check-run annotation reads are in flight.

## Caller revision guarantee

The caller injects an `AnnotationInventorySource` whose `readBinding` method returns a complete, revision-identified `AnnotationInventoryBinding` covering:

- `revision`: a non-empty string identifying this exact inventory view;
- `scope`: authorized `installationId`, `repositoryId`, and 40-character lowercase `headSha`;
- `complete`: whether the binding snapshot covers all relevant check runs and uploads;
- `checkRunIds`: unique positive check-run IDs for this scope;
- `uploads`: normalized SARIF uploads (and any verified `unrelatedCheckRuns` attestations);
- `toolProvenance`: trusted lookup mapping `(appId, checkRunId)` to `{ toolName, toolVersion, tier }`.

**Guarantee required from the caller:** `revision` must change whenever `scope`, `checkRunIds`, `uploads`, `unrelatedCheckRuns`, trusted provenance, or completeness changes for the binding. Because upload payloads can be large and `toolProvenance` is a callback, the wrapper relies on `revision` (plus explicit `scope`, `complete`, and `checkRunIds` checks) to detect drift across the ingestion interval.

## Behavior

1. Read and validate the initial binding snapshot. If the source is unavailable, the binding is invalid, or `complete !== true`, return `{ status: 'uncertain', reason }` without calling `reader.readAnnotations`.
2. Call `ingestCheckAnnotations` with the captured initial binding and `AbortSignal`. Normalization and overlap classification are reused unchanged.
3. Read and validate the binding snapshot again after ingestion finishes.
4. Return `{ status: 'reconciled', revision, scope, results }` only when both observations are complete and agree on `scope`, `revision`, and `checkRunIds`.
5. Treat changed uploads (via `revision`), withdrawn runs (via `revision` or `checkRunIds`), head or scope changes (`scope_changed`), incomplete rereads (`incomplete_snapshot`), invalid bindings (`invalid_binding`), and unavailable sources (`source_unavailable`) as `{ status: 'uncertain', reason }` without returning reconciled results.
6. Check `signal.aborted` before and after both binding reads and inside `catch` handlers so cancellation propagates even when the source ignores `AbortSignal` or rejects after abort.

## Offline test coverage

`packages/evidence/test/annotation-inventory-recheck.test.ts` covers:

- unchanged repeat returning attributed, classified results;
- an upload arriving during the second read returning `uncertain` (`revision_changed`), and a fresh retry classifying the overlapping run as `unresolved` so it cannot be counted twice;
- head SHA change returning `uncertain` (`scope_changed`);
- withdrawn run returning `uncertain` (`revision_changed`);
- incomplete initial read and incomplete reread returning `uncertain` (`incomplete_snapshot`);
- unavailable source on initial or final read returning `uncertain` (`source_unavailable`);
- invalid binding revision returning `uncertain` (`invalid_binding`);
- cancellation during final verification (both resolving and rejecting after abort).

## Limits still open

Live check-run discovery, permission decisions, authoritative revisioned snapshot assembly, persistence, publication, and live GitHub verification remain outside `@ctr/evidence` and require the owning callers and maintainer decisions (see `docs/architecture/check-annotation-reconciliation.md`).
