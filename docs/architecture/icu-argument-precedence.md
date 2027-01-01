# ICU argument precedence

`compareIcuArgumentPrecedence` checks bounded, already parsed FormatJS observations against caller supplied message contracts. Each contract lists literal `[before, after]` argument name pairs. An exact target locale key in `localeOverrides` replaces the default pairs for that locale; no ordering rule is inferred from language or locale.

For each declared pair, the checker compares occurrences on matching reachable paths through select, plural, and ordinal branches. Selector paths retain the argument name and exact branch label, so nested paths are independent. A unique pair in reversed target order is reported as `reversed-order`. Missing arguments, repeated pair members, and differences in branch reachability have separate diagnostics. Other argument order is ignored. Markup is not inspected as text; only argument nodes in the parsed observations participate.

Inputs are trusted, bounded parsed observations and explicit contracts. The checker does not parse ICU text, infer intended precedence, consult CLDR, or verify rendered messages. Results are offline `static_tool` evidence, scoped to message ID, target locale, pair, and branch. Repeated ambiguous occurrences and unavailable syntax cannot establish order reliably; evidence remains limited to `static_tool`.
