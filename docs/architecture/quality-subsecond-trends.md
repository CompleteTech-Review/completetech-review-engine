# Sub-second quality trend ordering

`scoreFeedbackPrecisionSeries` returns observation points with canonical UTC RFC 3339
`asOf` strings: whole seconds as `YYYY-MM-DDTHH:MM:SSZ`, and fractional seconds with
trailing zeros stripped as `YYYY-MM-DDTHH:MM:SS.<fraction>Z`.

`AgentSeries` previously sorted rows with `asOf.localeCompare(...)`. Locale collation
can sort punctuation (`.`) before letters (`Z`) and is not safe for chronological
ordering of canonical UTC timestamps with optional fractional digits. Parsing with
`Date.parse` alone would also truncate timestamps to whole milliseconds and lose
ordering differences below a millisecond.

## Timestamp contract

- `AgentSeries` parses each `asOf` value as an RFC 3339 timestamp with whole-second
  epoch milliseconds and a fractional-second digit string with trailing zeros removed.
- Observations within each group sort by whole-second epoch milliseconds first, then
  by code-unit lexicographic comparison of the normalized fractional digits.
  - Whole seconds (`""`) sort before any non-zero fraction.
  - Fractions with common prefixes (for example `.1`, `.12`, `.1234`, `.12345`) sort
    chronologically with full precision preserved, including differences below a
    millisecond.
- Invalid `asOf` timestamps throw an error instead of falling back to string collation.
- Original `asOf` strings remain intact in rendered `<time dateTime={point.asOf}>`
  elements and in `agentObservationId(point)` row IDs so existing links continue to
  target the intended row.
- Input `points` arrays are never mutated.

## Shared verification fixture

`fixtures/evaluation/quality-subsecond-trends-v1/fixture.json` follows the roundtrip
pattern documented in [quality series scorer roundtrip](../evaluation/quality-series-scorer-roundtrip.md).
It covers whole seconds, fractional digits with common prefixes, sub-millisecond
differences, zero verdicts (unavailable precision), and two model revisions.

- `packages/evaluation/test/quality-subsecond-trends.test.ts` checks that
  `scoreFeedbackPrecisionSeries` produces `expectedPoints` for both ordered and
  reversed boundary inputs.
- `apps/web/test/quality-subsecond-trends.test.tsx` renders a scrambled copy of
  `expectedPoints` through `AgentSeries` and asserts row order, zero-verdict cells,
  exact displayed timestamps, observation IDs, and input immutability.

This covers offline preview ordering only. It does not change the evaluation scorer
or establish live dashboard ingestion.
