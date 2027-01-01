# ICU hour cycle preservation

`compareIcuHourCyclePreservation` compares explicit hour cycle symbols in
normalized ICU time skeletons for retained `time` arguments across bounded
source and translated observations. It is an offline static tool with
deterministic diagnostics and the fixed `static_tool` evidence ceiling. It
returns message IDs, argument names, branch paths, normalized skeletons, hour
cycles, and source/target locations; it never returns raw message bodies.

## Input assumptions

This helper reuses the parsed message, argument, and selector conventions of
`icu-format-style-parity.ts`: dense arrays of uniquely identified observations
with 1-based locations and a status of `parsed`, `unavailable`, or
`unsupported`, plus `requiredMessageIds` and completeness flags. Leading `::`
is stripped from skeletons and internal whitespace is collapsed.

## Hour cycle mapping

Supported explicit hour symbols are mapped to their distinct cycles:

- `K` -> `h11` (0-11, midnight is 0)
- `h` -> `h12` (1-12, midnight is 12)
- `H` -> `h23` (0-23, midnight is 0)
- `k` -> `h24` (1-24, midnight is 24)

Field width (for example `H` vs `HH`) and field ordering (for example `HHmm` vs
`mmH`) are ignored. Single-quoted literal text is skipped without interpreting
letters inside quotes as hour symbols.

## Comparison and unresolved cases

Only `time` arguments retained on both sides with the same case-sensitive name
and complete branch path inside `requiredMessageIds` are compared. Repeated
arguments at the same branch path are matched by cycle regardless of order, and
remaining unmatched pairs are compared. Sibling selectors with swapped cycles
are reported at their exact branch paths.

The following are reported as `hour-cycle-unresolved`:

- locale-preferred hour symbols (`j`, `J`, `C`)
- contradictory hour symbols in one skeleton (multiple explicit cycles or a mix
  of explicit and locale-preferred symbols)
- malformed skeletons (empty after normalization, unterminated single quotes,
  or unsupported unquoted characters)
- unavailable formatting metadata (`formatting: { status: 'unavailable' }`)
- an explicit cycle paired with omitted default formatting, style-only
  formatting, or a skeleton containing no hour symbol

Unavailable whole-message parsing yields `syntax-unavailable`; unsupported
syntax yields `unsupported-syntax`. Malformed or oversized input throws rather
than guessing. Traversal bounds reuse `FORMATJS_PARITY_LIMITS`: up to 5,000
messages and required IDs, 50,000 nodes per inventory, 16 nested levels, 1,000
arguments per list, 64 branches per argument, 1,024 characters per ID, path, or
name, 256 characters per selector/style/skeleton/reason, 1,000,000 characters
per inventory, and 20,000 diagnostics.

## Scope limits

This helper does not apply locale preference defaults, format clock values,
check date fields or timezones, parse raw ICU messages, invoke FormatJS, run
tests in CI, or establish runtime behavior. Its output is limited to
`static_tool` evidence.
