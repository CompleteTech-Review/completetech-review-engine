# ICU format style parity

`compareIcuFormatStyleParity` compares formatting metadata for retained number,
date, and time arguments in bounded source and translated FormatJS observations.
It is an offline static tool with deterministic diagnostics and the fixed
`static_tool` evidence ceiling. It returns message IDs, argument names, branch
paths, and source/target locations; it never returns message bodies.

## Input assumptions

Callers provide dense arrays of uniquely identified observations with 1-based
locations and a status of `parsed`, `unavailable`, or `unsupported`, plus a list
of required message IDs and source/target inventory completeness flags. Parsed
arguments retain their recursive branch structure. An omitted `formatting`
property means the argument uses default formatting. `formatting: { status:
'available', style }` carries an explicit style; `skeleton` carries a parser
normalized skeleton (an optional leading `::` is removed and whitespace is
collapsed). `formatting: { status: 'unavailable' }` means metadata was not
available and is reported as inconclusive, never as default formatting.

## Comparison

Only number, date, and time arguments retained on both sides with the same
case-sensitive name, kind, and complete branch path are compared. Argument
ordering is ignored. Branch paths include each enclosing argument name and
selector, so a changed style is located to the exact matching branch. Explicit
style and normalized skeleton changes are reported independently; omitted style
or skeleton values remain distinct from supplied values. Matching formatting
metadata produces no diagnostic. Missing arguments and changed argument kinds
are outside this check's scope.

Unavailable whole-message parsing yields `syntax-unavailable`; unsupported
syntax yields `unsupported-syntax`. Per-argument unavailable format metadata
yields `format-metadata-unavailable`. Malformed or oversized input throws rather
than producing guessed results. Bounds reuse `FORMATJS_PARITY_LIMITS`: up to
5,000 messages and required IDs, 50,000 nodes per inventory, 16 nested levels,
1,000 arguments per list, 64 branches per argument, 1,024 characters per ID,
path, or name, 256 characters per selector/style/skeleton/reason, 1,000,000
characters per inventory, and 20,000 diagnostics.

This helper does not parse raw ICU messages, invoke FormatJS, infer missing
parser metadata, decide locale conventions, prescribe a preferred style, run
tests in CI, or establish runtime behavior. Identical normalized styles in
translated text are treated as matching observations, not as proof of locale
appropriateness.
