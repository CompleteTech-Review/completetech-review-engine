# TestPilot link read consistency

`assembleCurrentTestpilotLinks` in `apps/worker/src/current-testpilot-links.ts`
already detaches the reader-owned link object before starting the final PR head
check. It passes a shallow copy of the expected binding to `readLinks` and
snapshots the returned binding, array, and rows with `structuredClone` before
awaiting `checkCurrentHead`.

See [TestPilot link read isolation](testpilot-link-read-isolation.md) and
[current-head check links](current-testpilot-links.md) for the full design.

## Consistency guarantees

- **Stable snapshot across the final head check:** mutating a reused reader
  buffer's `binding`, `links` array, `testId`, `checkRunId`, or `appId` while
  the deferred final head check is pending does not alter the attributed
  result. Likewise, a mismatched link binding remains `binding_mismatch` even
  if the buffer is repaired before the final head read resolves.
- **No cross-request reference sharing:** two overlapping calls sharing the
  same mutable reader buffer keep separate bindings and check references.
- **Withheld vs. unavailable attribution:** a changed head during the final
  check withholds the entire result (`status: 'withheld'`,
  `reason: 'head_moved'`). An unavailable link source preserves independent
  coverage and check inventory (`status: 'current'`,
  `checkAttribution: { status: 'unavailable', reason: 'links_unavailable' }`)
  without leaking error details.
- **Validation and evidence level:** existing attribution validation (such as
  `invalid_data` for invalid link rows) still applies to the snapshotted data,
  and all results keep `evidenceLevel: 'model_inferred'`.

## Limits

These checks use local readers only and do not authenticate external sources,
run tests, or establish live GitHub pull-request state. Callers must still
verify live PR identity and head SHA before publishing or acting on evidence.
