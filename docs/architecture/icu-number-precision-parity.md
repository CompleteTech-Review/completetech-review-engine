# ICU number precision parity

`compareIcuNumberPrecisionParity` compares explicitly normalized ICU number
skeleton precision settings for retained `number` arguments at matching branch
paths between source and translated observations. It is an internal offline
static tool with deterministic diagnostics and the fixed `static_tool` evidence
ceiling. It returns message IDs, argument names, branch paths, normalized
precision values, and source/target locations; it never returns message bodies
or relies on host locale defaults.

## Input assumptions

The input contract follows `icu-format-style-parity`: dense arrays of uniquely
identified observations with 1-based locations and a status of `parsed`,
`unavailable`, or `unsupported`, plus `targetLocale`, `requiredMessageIds`, and
`sourceComplete` / `targetComplete` flags. Bounds reuse `FORMATJS_PARITY_LIMITS`
(up to 5,000 messages and required IDs, 50,000 nodes per inventory, 16 nested
levels, 1,000 arguments per list, 64 branches per argument, 1,024 characters per
ID, path, or name, 256 characters per selector/style/skeleton/reason, 1,000,000
characters per inventory, and 20,000 diagnostics).

## Supported precision subset

Optional leading `::` is removed and whitespace is collapsed before tokenizing
the skeleton on spaces. Only effective fraction-digit precision is compared:

- `precision-integer` and `.` both normalize to
  `{ minFractionDigits: 0, maxFractionDigits: 0 }`.
- `.` followed by zero or more `0` digits followed by zero or more
  `#` digits (for example `.00`, `.0#`, `.##`, `.00##`) normalizes to
  `minFractionDigits = count('0')` and
  `maxFractionDigits = count('0') + count('#')`.
- `.0+` / `.0*` / `.+` / `.*` with an unbounded suffix and
  `precision-unlimited` normalize to `maxFractionDigits: null` (unbounded).

Non-precision stems such as `currency/...`, `scale/...`, `group-*`, `sign-*`,
`notation-*`, `compact-*`, `unit-*`, `decimal-*`, `integer-width/...`, and
`numbering-system/...` are kept separate and do not cause precision diagnostics.
A skeleton with no precision stem is normalized as `unspecified`.

## Unsupported modes and explicit uncertainty

Unsupported or ambiguous inputs never silently fall back to guessed precision:

- Significant digits (`@`, `@@`, `@@@`, `@##`, etc.) report
  `precision-mode-unsupported` (`significant-digits-unsupported`).
- Mixed fraction and significant-digit precision (for example `.00/@@@` or
  `.00 @@`) reports `precision-mode-unsupported` (`mixed-precision-unsupported`).
- Precision options attached after `/` (for example `.00/w`, `.00/r`),
  `precision-increment/...`, `precision-currency-standard`,
  `precision-currency-cash`, multiple precision tokens in one skeleton, and
  malformed dot tokens also report `precision-mode-unsupported`.
- `formatting: { status: 'unavailable' }` and named `style` values without an
  explicit skeleton report `precision-metadata-unavailable`.
- Multiple unmatched occurrences of the same `number` argument within the same
  branch path report `precision-alignment-ambiguous` instead of guessing which
  source occurrence maps to which target occurrence. Occurrences in separate
  branch paths are aligned independently.

## Diagnostics

- `integer-rounding-substituted`: target uses explicit integer precision
  (`minFractionDigits: 0, maxFractionDigits: 0`) where source did not.
- `precision-changed`: other differences in normalized minimum/maximum fraction
  digits or explicit vs. unspecified precision.
- `precision-alignment-ambiguous`, `precision-metadata-unavailable`,
  `precision-mode-unsupported`, `syntax-unavailable`, `unsupported-syntax`,
  `missing-message`, `missing-source-message`, `unknown-message`.

This helper does not parse raw ICU messages, invoke FormatJS or
`Intl.NumberFormat`, evaluate CLDR currency/default rounding rules, run tests
in CI, or establish runtime formatting behavior.
