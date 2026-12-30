# Open-PR sweep paged row recovery

The paged inventory readers in `apps/worker/src/open-pr-sweep.ts`
(`installationPage`, `repositoryPage`, and `openHeadPage`) now isolate bad rows
per entry before yielding, matching the legacy iterator behavior.

Previously, each page reader called `Array.prototype.map` on the page array
before yielding any row. A throwing getter, null entry, or throwing index
access in one row aborted the entire page read, discarding healthy sibling rows
and any valid continuation cursor.

`snapshotPageRows` validates that the page container is an array, then copies
each row by index inside its own `try`/`catch`. A row that throws or carries an
invalid installation or repository binding is recorded as `{ error: true }` and
counted in `result.failed` while valid siblings and valid continuations proceed.
Valid installation and open-head rows are copied once into frozen objects before
yielding, so mutations to original input objects in `enqueue` callbacks cannot
alter yielded data.

Page-level invariants are preserved: inconsistent `repositoryPage.installationId`
or `openHeadPage.repositoryId` scopes, non-array page containers, and empty or
repeated continuation cursors still reject the page before any row from that
page is yielded.

Offline tests in `apps/worker/test/sweep-page-row-recovery.test.ts` cover all
three paged levels with failing middle rows, later pages, mutating `enqueue`
callbacks, null and throwing-index rows, scope/container/cursor rejections, and
scheduled counts with next-tick recovery under fake timers. Admission policy,
scheduling frequency, and production wiring are unchanged.
