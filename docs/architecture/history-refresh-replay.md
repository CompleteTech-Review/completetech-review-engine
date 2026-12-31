# Result history refresh replay

`packages/review/test/history-refresh-replay.test.ts` exercises successive
`readPaginatedResultHistory` calls against one evolving offline local inventory.
It verifies that earlier results stay visible with accurate `stale` flags, only
current required results drive the provisional conclusion, and retained earlier
projections are never mutated by later reads.

## Replay sequence

1. **Complete blocking head (`headA`, `rev-1`, `pageSize: 1`).** Both required
   agents (`security` blocking, `quality` non-blocking) report on `headA`. The
   read spans two pages and returns `conclusion: 'blocking'` with both rows
   marked `stale: false`.
2. **Advance to a head missing required work (`headB`, `rev-2`, `pageSize: 2`).**
   Page boundaries and inventory revision change. `security` reports
   `non_blocking` on `headB`, while `quality` has not reported yet. The older
   `headA` rows stay visible with `stale: true`, the `headB` row has
   `stale: false`, and the provisional conclusion is `incomplete`.
3. **Late old-head result (`headB`, `rev-3`, `pageSize: 1`).** Page boundaries
   and revision change again. A late `non_blocking` result for the missing
   required agent (`quality`) arrives tagged with `headA`. It stays visible with
   `stale: true` and does not satisfy `headB`'s required work, so the
   conclusion remains `incomplete`.
4. **Complete the newer head (`headB`, `rev-4`, `pageSize: 3`).** `quality`
   reports `non_blocking` on `headB`. Every earlier `headA` result (including
   the old blocker and the late result) remains visible with `stale: true`, both
   `headB` rows have `stale: false`, and the provisional conclusion becomes
   `non_blocking`.
5. **Revision change within a read (`rev-4` -> `rev-5`, `pageSize: 2`).** The
   inventory appends a row and advances its revision between page 1 and page 2.
   The read fails with `{ status: 'unavailable', reason: 'read_failed' }` and
   exposes no `history` or `conclusion`, so no mixed snapshot escapes.

Two companion cases in the same test file cover:

- **Old clean head followed by a current blocker:** stale `non_blocking` rows
  from `headA` remain visible alongside current `headB` rows where `security`
  is `blocking`, yielding `conclusion: 'blocking'`.
- **Failed refresh followed by recovery:** a transient read failure on page 2
  returns `{ status: 'unavailable', reason: 'read_failed' }` with no partial
  output, and a subsequent read over the same inventory recovers with the full
  history and provisional conclusion.

Across all scenarios, earlier successful projection objects are deep-cloned
when captured and asserted equal after later successful, failing, or
revision-skewed reads to confirm no mutation occurs.

## Scope and limits

These tests cover the offline paginated reader and projection boundary only.
Durable storage, dashboard wiring, GitHub check publication, live concurrent
writes, and caller-side tenant/PR authorization remain out of scope.
