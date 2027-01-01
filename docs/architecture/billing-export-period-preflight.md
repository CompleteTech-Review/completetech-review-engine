# Billing export period preflight

`exportBillingUsageCsv` in `apps/api/src/billing-usage-csv.ts` already validated
the requested `[from, to)` usage window before calling its injected reader,
rejecting invalid ranges with `Error('Invalid billing usage export')`. Previously,
`exportBillingUsageSnapshotCsv` in `apps/api/src/billing-usage-snapshot.ts` copied
`range.from` and `range.to` inside its `try` block, opened and scanned the entire
snapshot source first, and only discovered an invalid window when delegating to
`exportBillingUsageCsv` at the end—where its outer `catch` converted the
validation failure into `{ status: 'unavailable' }` after closing the source.

## Change

- Added `BillingUsageRange`, internal `parseBillingUsageRange`, and exported
  `requireBillingUsageRange` in `apps/api/src/billing-usage-csv.ts` so both
  export paths share the exact same strict canonical UTC millisecond timestamp
  check (`YYYY-MM-DDTHH:mm:ss.sssZ` round-tripping through `Date#toISOString()`
  to reject impossible calendar dates and noncanonical representations) and
  strictly increasing endpoint check (`from < to`).
- `requireBillingUsageRange` reads `range?.from` and `range?.to` once, throws
  `Error('Invalid billing usage export')` on invalid input, and returns a fresh
  plain `{ from, to }` snapshot.
- `exportBillingUsageCsv` now calls `parseBillingUsageRange(range)` immediately
  after `requireBillingUsageContext(context)` and before checking `scanLimit` or
  calling `read`.
- `exportBillingUsageSnapshotCsv` now calls `requireBillingUsageRange(range)`
  immediately after `requireBillingUsageContext(context)` and outside its
  `try/catch` block before calling `source.open(authorized.tenantId)`. Invalid
  ranges reject with `Error('Invalid billing usage export')` without opening or
  closing the source, and valid ranges pass the captured `{ from, to }` snapshot
  to `exportBillingUsageCsv`.
- No HTTP routes, role checks, authentication mechanisms, or exported CSV usage
  fields (`repository,preset,settled_units`) were added or changed.

## Supported guarantees

- Authorization precedence is unchanged: when both `context` and `range` are
  invalid, both `exportBillingUsageCsv` and `exportBillingUsageSnapshotCsv`
  reject with `Error('Billing usage export unauthorized')` before reading or
  opening anything.
- Impossible calendar dates (such as non-leap February 29, April 31, February 30,
  month 13, day 00, hour 24, or second 60), equal endpoints, inverted endpoints,
  noncanonical timestamps (missing milliseconds, wrong fractional precision,
  explicit offsets, lowercase delimiters, whitespace, date-only strings), and
  malformed ranges reject with `Error('Invalid billing usage export')` with zero
  calls to `read`, `open`, `readPage`, or `close`.
- Caller mutations to `range` while `source.open` is pending cannot alter or
  invalidate the captured period, and each endpoint property is read once.
- Valid half-open `[from, to)` windows produce byte-for-byte identical CSV
  output between `exportBillingUsageSnapshotCsv` and direct
  `exportBillingUsageCsv` over the same settled contributions.

## Offline boundary and limits

- Offline only: this helper performs no database queries, HTTP serving, network
  calls, authentication verification, or live billing-provider I/O.
- Callers remain responsible for establishing the verified billing-admin
  `BillingUsageContext` and supplying a tenant-scoped, consistent
  `BillingUsageSnapshotSource` backed by settled usage data.
- This local helper fix does not expose a public export route, wire a ledger
  query, or resolve the owner decision required on `#839` regarding the
  billing-admin CSV disclosure scope for repository and preset usage.

## Evidence level

Offline unit tests in
`apps/api/test/billing-export-period-preflight.test.ts` cover impossible calendar
dates, equal and inverted endpoints, noncanonical timestamps and malformed
ranges, authorization precedence, mutating ranges while `open` is pending,
single-read endpoint capture, and byte-for-byte parity with direct CSV export
over valid half-open boundary rows (including leap-day and 1ms windows). Existing
suites in `apps/api/test/billing-usage-csv.test.ts`,
`apps/api/test/billing-usage-snapshot.test.ts`, and
`apps/api/test/usage-export-row-ownership.test.ts` also pass offline. No live
database, HTTP route, or production billing integration test was run.
