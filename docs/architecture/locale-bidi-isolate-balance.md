# Locale bidi isolate balance

`analyzeLocaleBidiIsolateBalance` checks decoded literal segments emitted by a
trusted FormatJS or i18next parser. It pairs LRI, RLI and FSI with PDI inside
each possible rendered message path. Interpolation nodes contribute no literal
characters; this check does not require variables to be isolated.

Choice branches are expanded as independent paths, so controls in mutually
exclusive alternatives are never paired. Unmatched PDI and unclosed isolates
include the message key, source location, segment index, and branch selectors.
An incomplete message inventory or branch list marks the result uncertain;
findings still describe only the supplied literal segments. Input size, nesting,
path expansion, and diagnostic counts are bounded, and diagnostics have stable
ordering.

This is `static_tool` evidence about the decoded source text only. It does not
inspect interpolation values or make claims about rendered layout, bidi
algorithm behavior, or whether every variable should be isolated. Parsing,
execution, package exports, and runtime integration remain caller responsibilities.
