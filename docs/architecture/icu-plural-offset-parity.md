# ICU plural offset parity

`compareIcuPluralOffsets` compares bounded, caller-normalized source and target
observations for required messages. It considers `plural` and `selectordinal`
arguments only. Each plural is identified by its ordered argument path, including
ancestor argument names and branch selectors, so repeated names in separate nested
branches remain distinct and branch reordering has no effect. When multiple plural
arguments share the same path, their occurrences are paired in traversal order.

A parsed plural may carry an explicit finite, non-negative safe integer `offset`.
Omitted offsets normalize to zero, matching ICU's default. Thus explicit zero and
omission are equivalent. A changed normalized offset reports both message locations,
the plural argument and its path because it changes the number substituted for `#`.
A plural with no corresponding path on the other side reports `missing-counterpart`.
Unavailable parsing reports `syntax-unavailable`; unsupported syntax is reported
separately. The comparison does not infer omission from an unavailable parse.

The input is already parsed data; this helper neither parses nor executes customer
messages. Inputs use the FormatJS observation limits exported as
`ICU_PLURAL_OFFSET_LIMITS`. Results carry `static_tool` evidence and do not claim
that an external parser ran or that observations are complete beyond the supplied
completeness flags.

This check does not enforce exact selector parity, validate CLDR categories, or
assess translation quality.
