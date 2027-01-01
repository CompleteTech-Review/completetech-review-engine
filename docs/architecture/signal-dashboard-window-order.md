# SignalWatch comparison window ordering

`comparisonWindowSchema` in `packages/review/src/telemetry-dashboard-panels.ts` validates each binding's `comparisonWindow` locally during input parsing before binding or evidence assessment runs. Both the finding and every observation must supply ISO 8601 timestamps with explicit offsets where `from` is chronologically strictly before `to`.

## Validation rules

- Offsets are resolved to UTC epoch seconds so comparisons are offset-aware rather than lexical. Dates are constructed with `setUTCFullYear` and `setUTCHours` to avoid two-digit year remapping.
- Fractional seconds accepted by `z.iso.datetime({ offset: true })` are preserved without rounding or truncating to JavaScript milliseconds. Trailing fractional zeros are stripped and the remaining digit strings are compared lexicographically after equal whole seconds.
- Reversed endpoints, equal instants with identical or different offsets, and reversed sub-millisecond intervals are rejected with a Zod validation error on the comparison window.
- Valid intervals spanning midnight (including offset representations) pass ordering validation.
- Existing exact string equality checks in `bindingKey` and `matchesBinding` are unchanged, so identically worded instants represented with different offsets still do not match across bindings.
- Valid non-reproducing comparisons retain the finding's original evidence level, and empty complete versus incomplete snapshots keep their distinct card and summary text.

## Scope and limits

This is a local, offline validation change with no Grafana calls and no new query policy. Live customer CI integration, Grafana/Prometheus data-field approval, and full CI suite execution remain outside this change.
