# Open-PR sweep page membership capture

Paged PR discovery in `apps/worker/src/open-pr-sweep.ts` (`installationPage`,
`repositoryPage`, and `openHeadPage`) captures each page's row count once before
reading entries.

Previously, `snapshotPageRows` evaluated `rawRows.length` on every loop
iteration. If a row accessor reused or mutated its containing array during
capture, shrinking the array caused later original positions to be silently
skipped, while extending the array caused appended entries outside the original
page to be processed.

`snapshotPageRows` now validates that the page container is an array, captures
`rawRows.length` once, and iterates from `0` up to that fixed extent. Each
original position is checked with `Object.hasOwn(rawRows, index)` inside its own
`try`/`catch`:

- Missing positions (sparse holes or entries dropped when the array shrinks) and
  unreadable positions (throwing index or property getters) are recorded as
  `{ error: true }` and counted in `result.failed`.
- Valid sibling rows and valid continuation cursors continue to be processed.
- Appended positions beyond the captured page extent are ignored.

Page budgets (`maxPagesPerListing`), page scope checks
(`repositoryPage.installationId` and `openHeadPage.repositoryId`), legacy
iterator mode (`installations` and `openHeads`), and the installation/head
bindings passed to `enqueue` are unchanged.

Offline tests in `apps/worker/test/sweep-page-membership.test.ts` cover all
three paged levels with row accessors that shrink or extend their containing
array, sparse holes and unreadable index slots, preserved page budgets, scope
checks, legacy iteration, and a scheduled sequence through `createSweepReporter`
showing that a shortened page breaks the consecutive missed-work streak while a
later clean sweep reuses previously admitted heads. Inventory and admission
remain entirely local; production scheduling, trusted inventory, and durable
admission wiring stay open.
