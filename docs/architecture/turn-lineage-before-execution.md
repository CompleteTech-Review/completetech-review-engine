# Turn lineage before execution

`withTurnLineageBeforeExecution` is an internal helper in `packages/review/src/turn-lineage.ts`
that wraps the `SyntheticTurnExecutor` passed to `executeWorkflowModelStep` without changing
existing callers or importing database internals into `@ctr/review`.

The caller supplies an authorized writer matching the derived context lineage contract
(`write(request, signal) => Promise<{ id, contentHash }>`), the pinned `parentId` and child
snapshot `id`, and the underlying `SyntheticTurnExecutor`. Both snapshot identities are
captured at wrapper creation time and checked as distinct UUIDs.

Before invoking the underlying executor, the wrapper:

1. Checks the request's cancellation signal and absolute deadline.
2. Validates the binding (`tenantId`, `runId` as UUIDs and `headSha` as a 40-char lowercase hex SHA).
3. Captures the exact UTF-8 bytes of `context.encodedContext`, checks that `byteLength` matches,
   and rejects empty contexts or contexts larger than the 4 MiB lineage writer limit
   (`MAX_TURN_LINEAGE_BYTES`).
4. Computes the SHA-256 hex digest of those exact bytes and passes a defensive byte copy to
   `writer.write(recordRequest, signal)` so recording time shares the existing cancellation
   and deadline budget enforced by `executeWorkflowModelStep`.
5. Re-checks cancellation and deadline after the write settles, then verifies that the returned
   receipt matches the pinned child `id` and computed `contentHash`.
6. Invokes the underlying executor with a frozen request carrying the exact bytes that were
   recorded and verified.

Errors are generic short codes and omit context bytes, digests and raw payloads.

## Boundaries and open work

- This helper is internal and is not exported from `packages/review/src/index.ts`.
- Unit tests in `packages/review/test/turn-lineage-before-execution.test.ts` use a local storage
  double shaped like `createDerivedContextLineageWriter` in `packages/db`.
- Live PostgreSQL persistence, encrypted durable storage of derived bytes, caller authorization,
  and worker wiring remain outside this change.
