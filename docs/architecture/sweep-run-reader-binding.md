# Open-PR sweep run reader binding

At the start of each `run()`, `createOpenPrSweep` reads the selected inventory
reader family and `enqueue` callback from the supplied `ports` object once,
validates them before any enumeration starts, and binds calls to the original
`ports` receiver using `Reflect.apply`.

## Selection and validation

- If all three paged readers (`installationPage`, `repositoryPage`, and
  `openHeadPage`) are defined, paged inventory is selected and the legacy
  iterators are not read or called.
- If none of the paged readers are defined, the legacy `installations` and
  `openHeads` iterators are selected.
- If only one or two paged readers are defined, if any selected reader or
  `enqueue` is not callable, or if accessing a selected property throws, the run
  records `failed: 1` and returns before invoking any reader or `enqueue`.

Because the binding is captured for the active run, mutating, replacing, or
deleting readers or `enqueue` on the `ports` object mid-sweep does not affect
remaining pages, repositories, heads, or admissions in that run. Every call
continues to invoke the originally captured function with the original `ports`
object as its receiver (`this`).

## When replacements take effect

Replacements made on the `ports` object take effect on the next `run()` (or the
next scheduled timer tick after a prior run completes). `maxPagesPerListing`
remains validated and captured once when `createOpenPrSweep` is called, and
per-row error isolation in paged listings is unchanged. If a scheduled tick
encounters a reader access failure or unusable port set, it reports the failure
and a subsequent tick recovers once the ports are valid again.

Offline tests in `apps/worker/test/sweep-run-reader-binding.test.ts` cover paged
and legacy mid-run mutation, receiver preservation, single-read capture,
throwing getters, non-callable ports, fresh runs after replacement, page bounds
and per-row error isolation, and timer recovery. Production inventory, cadence,
and durable admission storage are unchanged.
