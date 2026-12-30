# ICU exact branch argument placement

`compareIcuExactBranchArguments` is an internal offline check over two decoded
FormatJS message observations. It compares explicit numeric branches on matched
`plural` and `selectordinal` arguments. A diagnostic identifies an argument and
kind that disappeared from one retained exact branch while remaining in another
exact branch of the same plural node. The result includes the message ID,
selector path, target selector, and target source location; it never includes raw
message text.

Numeric selectors use the supported FormatJS exact-selector form `=digits` with
an optional decimal fraction. Leading whole-number zeroes and trailing fraction
zeroes are normalized, so `=01.500` and `=1.5` pair. Category branches such as
`one`, `few`, and `other` are ignored. Plural nodes pair only when their
controlling argument, kind, enclosing branch path, and numeric offset match.
Repeated exact selectors that normalize to the same value are ambiguous.

Inputs are bounded with `FORMATJS_PARITY_LIMITS`. Missing or ambiguous selector
evidence, a changed offset, unavailable parsing, or unsupported argument syntax
produces an inconclusive result or suppresses a placement finding. The helper
does not parse ICU text, infer branch equivalence, validate CLDR categories,
evaluate runtime output, or establish translation quality. Its findings are
static observations and require review in the context of the source and target
messages.
