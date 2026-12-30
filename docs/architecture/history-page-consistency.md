# Paginated result history consistency

`packages/review/src/history-page-consistency.ts` adds a reusable offline
paginated reader for `readBoundResultHistory`:

- `createPaginatedHistoryReader` returns a `readFixture` adapter compatible with
  `readBoundResultHistory`.
- `readPaginatedResultHistory` wraps `readBoundResultHistory` with that adapter
  and also rechecks `getCurrentHead` between pages so mid-read head movement
  stops further page reads immediately (including if the head moves away and
  back before the final check).

## Guarantees

1. **Same binding and inventory revision on every page.** Each page must repeat
   the captured tenant, repository and pull request binding and carry the same
   non-empty opaque inventory revision as the first page.
2. **Bounded opaque cursor progress.** The caller supplies `maxPages` (bounded
   safe integer from `1` to `10_000`). Cursors must be non-empty, trimmed opaque
   tokens without control or surrogate characters, and repeated cursors or cycles
   abort the read.
3. **Explicitly complete terminal page.** Rows are only returned to
   `readBoundResultHistory` (and projected by `projectResultHistory`) after a
   terminal page with `complete: true` and no `nextCursor`. A `complete: true`
   page with a `nextCursor` is rejected as invalid, and a `complete: false`
   terminal page or exhausted page budget returns `partial_inventory`.
4. **Per-page snapshotting.** Each page's binding, metadata and rows are copied
   synchronously by index into fresh plain objects before the next async page
   read can reuse or mutate its buffers.
5. **No duplicate identities or partial conclusions.** Duplicate result `id`
   values across or within pages fail immediately with `read_failed`, and any
   read failure returns an `unavailable` result with no `history` or
   `conclusion`.

## Limits

This is an offline boundary only. The caller remains responsible for
authenticating the tenant and authorizing the PR binding. There is no new
persistence layer, dashboard wiring or GitHub API request here. Live race
behavior against durable storage and GitHub remains unproven.
