# History page partition parity

`packages/review/test/history-page-partition-parity.test.ts` checks that
splitting a complete, ordered result history across contiguous pages cannot
change how stale results affect the projected stale flags or conclusion. No
production code, persistence or dashboard wiring is changed.

## Fixture and scenarios

All valid reads keep a fixed binding (`tenant-1`, repository `42`, pull
request `7`), fixed revision (`inv-rev-1`), fixed current head accessor, and
required-agent set `['security', 'quality', 'perf']`.

For each ordered history of length `n`, the suite enumerates all `2^(n - 1)`
contiguous non-empty page splits and compares:

1. the independently stated expected `{ history, conclusion }` (stale flags and
   conclusion derived from the fixture definition),
2. `projectResultHistory` called directly on the unpaged ordered history, and
3. `readPaginatedResultHistory` reading each contiguous page split.

Scenarios covered:

- **Base history (5 rows, 16 splits):** stale blockers on `HEAD_C` and `HEAD_B`,
  current `non_blocking` results for `security` and `quality` on `HEAD_A`, and a
  current `incomplete` result for required specialist `perf` on `HEAD_A`.
  Expected stale flags `[true, true, false, false, false]`, conclusion
  `incomplete`. Also checked through `createPaginatedHistoryReader` wired into
  `readBoundResultHistory` across all 16 splits.
- **Current blocker (5 rows, 16 splits):** stale rows on `HEAD_C` and `HEAD_B`,
  current `non_blocking` results for `security` and `perf`, and a current
  `blocking` result for `quality` on `HEAD_A`. Expected stale flags
  `[true, true, false, false, false]`, conclusion `blocking`.
- **Missing required agent (4 rows, 8 splits):** includes a stale
  `non_blocking` result for `perf` on `HEAD_B` and current `non_blocking`
  results for `security` and `quality` on `HEAD_A`. Expected stale flags
  `[true, true, false, false]`, conclusion `incomplete`.
- **New head transition (5 rows, 16 splits):** first confirms the 4-row history
  on `HEAD_A` projects `non_blocking`, then advances the expected head to
  `HEAD_NEXT` with only a current `non_blocking` result for `security`. Earlier
  successes for `security`, `quality` and `perf` become stale. Expected stale
  flags `[true, true, true, true, false]`, conclusion `incomplete`.

## Failure checks

- **Duplicate ID across page boundaries:** places `dup-res` at the start and end
  of a 4-row history and tests all 7 multi-page splits (and an additional 3-page
  split where the duplicate lands on page 2). `projectResultHistory` throws
  `Invalid result history`, and `readPaginatedResultHistory` returns
  `{ status: 'unavailable', reason: 'read_failed' }` with no `history` or
  `conclusion` fields, stopping as soon as the duplicate is read.
- **Mid-read revision change:** for every multi-page split of the base history
  (15 splits) and every page index `>= 1`, switches the revision from
  `inv-rev-1` to `inv-rev-2`. `readPaginatedResultHistory` returns
  `{ status: 'unavailable', reason: 'read_failed' }` with no `history` or
  `conclusion` fields, stopping on the changed page.

## Limits

- This is an offline proof over small, synthetic in-memory fixtures (4 to 5
  rows, SHA-1 format only). It does not exercise empty-page padding, SHA-256
  heads, or histories larger than 5 rows.
- Contiguous partitioning assumes the upstream reader preserves row order and
  does not omit or reorder rows across pages.
- Binding, current head and revision consistency are injected test seams. Live
  authorization, durable storage, snapshot isolation, concurrent head updates,
  dashboard rendering and GitHub check publication remain unproven until
  integrated by the repository maintainers.
