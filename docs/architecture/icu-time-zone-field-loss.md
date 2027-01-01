# ICU time-zone field loss

`compareIcuTimeZoneFieldLoss` checks whether translated ICU `time` argument
skeletons preserve the explicit time-zone display requested by their source
skeleton. It is an internal offline static helper in
`packages/evidence/src/icu-time-zone-field-loss.ts` with deterministic
diagnostics and the fixed `static_tool` evidence level. Package exports and live
execution are unchanged.

## Input assumptions and limits

Inputs follow `ICU_FORMAT_STYLE_PARITY_LIMITS`: bounded dense arrays of unique
message observations with 1-based locations, recursive branch structure, and a
status of `parsed`, `unavailable`, or `unsupported`, plus required message IDs
and source/target inventory completeness flags. Malformed or oversized inputs
throw rather than guessing.

Optional leading `::` is stripped from skeletons and outer whitespace is
collapsed. Single-quoted literal segments (`'...'`, with `''` as an escaped
quote) are skipped so literal letters are not misclassified as zone fields.

## Comparison semantics

Only `time` arguments retained on both sides with the same case-sensitive name
and complete selector branch path are compared. Argument ordering is ignored.

Time-zone skeleton symbols outside quoted literals are grouped into two
families:

- **Named zone**: `z`, `v`, `V` (any width)
- **Numeric offset**: `O`, `Z`, `X`, `x` (any width)

Locale-specific field ordering, repeated field widths (for example `z` vs
`zzzz` or `O` vs `OOOO`), and switches within the same family (`z` vs `v`, `O`
vs `X`) produce no diagnostic. When the source skeleton requests at least one
zone field:

- Dropping all zone fields (including switching to default formatting) reports
  `time-zone-field-lost`.
- Switching between a named zone and a numeric offset (or dropping one family
  from a skeleton that requested both) reports `time-zone-field-family-changed`.

## Inconclusive cases and non-goals

Whole-message `unavailable` or `unsupported` observations yield
`syntax-unavailable` or `unsupported-syntax`. Per-argument unavailable
formatting metadata, unterminated quotes inside skeletons, and target named
styles without an explicit skeleton (when the source requests a zone field)
yield `format-metadata-unavailable`. Missing messages under incomplete
inventories yield `unknown-message`.

This helper does not parse raw ICU messages, invoke FormatJS or CLDR, infer a
user's actual time zone, compare formatted date/time strings, or claim runtime
localization correctness.
