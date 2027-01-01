# Suite configuration identity in the quality preview

The offline quality suite preview at `/dashboard-preview/quality` projects
`FullSuiteDelivery` / `FullSuiteResults` summaries (`packages/evaluation/src/full-suite-results.ts`)
through `parseSuiteSummary` and renders them in `SuiteResults`
(`apps/web/app/dashboard-preview/quality/suite-results.tsx`).

When a nightly or pre-release report contains multiple evaluation groups for the
same corpus, `corpusDigest` alone does not identify a group.

## Fixture contract

Each entry in `report.groups` may supply `configurationDigests`:

- When **omitted** (`undefined`): treated as absent configuration metadata for
  legacy synthetic single-group summaries. Projected as an empty array (`[]`),
  rendered as `Configuration digests: Not provided`, and never guessed from a
  preset or model name.
- When **present**: must be a non-empty array of at most `1000` unique tokens
  matching `SAFE_TOKEN` (`/^[A-Za-z0-9][A-Za-z0-9._:-]{0,127}$/`). Non-arrays,
  empty arrays, non-string elements, invalid tokens, duplicate digests, and
  oversized arrays are rejected at the boundary without echoing raw input.
- Validated `configurationDigests` are sorted lexicographically so group
  identity is independent of input order (for example, multiple timeout variants
  grouped together by `groupedReceiptReport`).

## Group identity, keys, and accessibility

- Canonical group identity is `JSON.stringify([corpusDigest, configurationDigests])`.
  Duplicate group identities within a single report are rejected at the boundary
  to prevent ambiguous rows and React key collisions.
- `SuiteResults` uses the canonical group identity as the React `key` for each
  group row.
- Each group renders with `role="group"` and an `aria-label` containing the full
  `corpusDigest` and full sorted `configurationDigests` (or
  `configuration digests not provided` when absent). The full digests are also
  rendered in visible text so groups remain distinguishable even when shortened
  12-character prefixes coincide.
- Raw `configuration`, receipt bodies, prompts, and provider output fields are
  stripped by `parseSuiteSummary` and never rendered.
- Partial outcomes, missing data, failed runs, and failed notifications remain
  separate from group metrics; `null` metrics render as `Unavailable` and
  adjacent `0` values render as `0.0%` or `0.0`.

## Scope and open limits

This change covers only the offline web parser, preview rendering, and tests.
Suite execution, scheduling, receipt storage, and owner failure notification
delivery are unchanged.
