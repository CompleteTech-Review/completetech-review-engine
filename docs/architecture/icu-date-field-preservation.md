# ICU date field preservation

`compareIcuDateFieldPreservation` checks semantic field loss in parsed ICU
`date` and `time` skeletons across bounded source and translated FormatJS
observations. It is an offline static tool with deterministic diagnostics,
the fixed `static_tool` evidence level, and a `checked` or `inconclusive`
result status.

## Supported skeleton subset

An optional leading `::` is removed and ASCII whitespace is collapsed. The
remaining characters must be ASCII spaces or runs of supported field letters
with valid CLDR-style widths:

| Semantic field     | Field letters                     | Accepted run width                              |
| ------------------ | --------------------------------- | ----------------------------------------------- |
| `era`              | `G`                               | 1–5                                             |
| `year`             | `y`                               | 1–4                                             |
| `quarter`          | `Q`, `q`                          | 1–5                                             |
| `month`            | `M`, `L`                          | 1–5                                             |
| `day`              | `d`                               | 1–2                                             |
| `weekday`          | `E`, `e`, `c`                     | 1–6                                             |
| `dayPeriod`        | `a`                               | 1–5                                             |
| `hour`             | `h`, `H`, `K`, `k`                | 1–2                                             |
| `minute`           | `m`                               | 1–2                                             |
| `second`           | `s`                               | 1–2                                             |
| `fractionalSecond` | `S`                               | 1–6                                             |
| `timeZone`         | `z`, `Z`, `O`, `v`, `V`, `x`, `X` | `z`/`V`: 1–4; `Z`/`x`/`X`: 1–5; `O`/`v`: 1 or 4 |

Field order and equivalent widths or aliases within each row normalize to the
same canonical semantic field set, so presentation changes such as `yyyyMMMd`
to `d LLLL y` or `h` to `HH` produce no diagnostic. Unknown letters,
punctuation or literal quotes, empty skeletons, out-of-range widths, and
duplicate semantic fields in one skeleton are reported as
`unsupported-skeleton-field` and mark the result `inconclusive`.

## Comparison and uncertainty

Arguments are grouped by `(messageId, argumentName, kind, branchPath)` for
`date` and `time` arguments retained on both sides. A different argument
gaining a field does not mask loss on the original argument, and a missing
field in one branch is located to that exact branch path. Repeated occurrences
at the same path are matched by identical normalized field set first; remaining
pairs are compared deterministically and report `date-field-lost` with
`sourceFields`, `targetFields`, and `missingFields`. Additional fields in the
target are not treated as loss.

Named styles (`formatting.style`), omitted default formatting, and unavailable
parser metadata (`formatting.status === 'unavailable'`) are never resolved
against locale defaults. They emit `date-style-uncertain` or
`format-metadata-unavailable` and mark the result `inconclusive`. Whole-message
`unavailable` and `unsupported` statuses emit `syntax-unavailable` and
`unsupported-syntax`.

Input bounds reuse `ICU_FORMAT_STYLE_PARITY_LIMITS`, including
`maxDistinctArgumentsPerMessage`. Malformed, cyclic, duplicate, or oversized
inputs throw rather than guessing. Missing arguments and argument multiplicity
mismatches remain outside this helper's scope. No real dates are formatted and
no public package exports are changed.
