# ICU select branch parity

`compareIcuSelectBranchParity` compares ordinary ICU `select` nodes in bounded,
already parsed FormatJS observations for required message IDs. It complements
[`compareFormatJsPlaceholders`](formatjs-placeholder-parity.md), which aggregates
argument names across branches, and [`checkIcuPluralSelectors`](icu-plural-selectors.md),
which owns plural and ordinal category validation against caller-supplied CLDR data.
This check is offline, does not parse message text, emits `static_tool` evidence, and
never includes translated prose.

Select nodes are paired by their exact path of argument names and enclosing branch
labels. Branch labels are compared as exact strings, independent of order. Each
corresponding branch compares its direct required argument names, so moving an
argument between branches is reported even when the message-wide argument sets
remain equal. `other` is required for each ordinary select. Nested selects are
checked recursively with the full selector path. Plural and ordinal branch labels
are traversed only to locate nested ordinary selects, and nested selects are
compared only under category labels present on both sides. One-sided plural or
ordinal categories are left to the CLDR checker, which owns their category rules.

Repeated select nodes at the same path, or repeated branch labels, make pairing
ambiguous and produce `ambiguous-select` with an `inconclusive` result. Unsupported
or unavailable observations and absent messages in incomplete inventories are also
inconclusive. Complete inventories report missing messages directly. Diagnostics
are deterministic and include source and target locations but no message bodies.
When a select exists at a path on only one side, the checker reports
`missing-select` or `added-select` at that path and keeps the result checked. A
select node whose branch data is unavailable is reported as unsupported syntax and
makes the result inconclusive.

The input contract and resource limits reuse `FORMATJS_PARITY_LIMITS`. Inputs are
bounded parsed observations; no parser, translation service, CLDR lookup, or runtime
verification is performed. Evidence is limited to `static_tool`.
