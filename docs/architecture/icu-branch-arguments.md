# ICU select branch argument placement

`compareIcuBranchArguments` is an internal offline check over two decoded
`FormatJsMessageObservation` trees. It reports a `misplaced-argument` when an
argument with the same name and kind occurs in a different branch of a matched
`select`, while the message-wide name and kind set remains unchanged. Diagnostics
include the message ID, selector path, target branch selector, and target source
location. Raw translation text is never accepted or returned.

Arguments are compared as sets, so harmless reordering and repeated uses do not
change the result. Nested selects are matched by their enclosing select path.
Plural and `selectordinal` branches are not paired by category because category
sets can vary by locale; nested selects behind those branches are consequently
left unclassified by this check.

Unavailable or unsupported parses produce an explicit inconclusive diagnostic.
A changed message-wide argument set or duplicate selector labels also makes the
result inconclusive, since branch movement cannot be established reliably. Only
already parsed observations are considered; this helper does not parse messages,
validate selector coverage, interpret plural offsets or CLDR rules, or assess
translation quality. It applies the bounds in `FORMATJS_PARITY_LIMITS` and runs
without I/O or external dependencies.
