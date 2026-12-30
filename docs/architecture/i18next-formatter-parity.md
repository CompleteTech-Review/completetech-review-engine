# i18next formatter parity

`compareI18nextFormatterParity` compares formatter use in explicitly required,
corresponding string leaves of decoded source and target i18next resources. It is
offline and deterministic. The result is attributed as `static_tool`, and
diagnostics contain paths and interpolation metadata only; translated message
bodies are never returned. The helper does not execute i18next or any formatter.

## Supported subset

Only the default `{{` and `}}` interpolation delimiters are supported. Each
placeholder must contain one variable name, optionally followed by a comma and
one named formatter, such as `{{when, date}}` or `{{amount, number}}`. The
unescape prefix is supported only immediately before the variable, as in
`{{- html, raw}}`. Variable names and formatter names are case-sensitive.

For each variable name and escaping mode, the helper compares the set of
formatter names. Order and repeated identical tokens do not matter; two
different formatter names on repeated occurrences remain distinct. Formatter
absence is also compared, so replacing `{{count, number}}` with `{{count}}`
reports the lost name. A changed name is represented by a missing source name
and an added target name. Changes to translated prose are ignored.

Nested `$t(...)` calls, custom delimiters, formatter arguments or options,
multiple formatters, malformed braces, and other ambiguous syntax yield
`unsupported-syntax` and an `inconclusive` result for that resource comparison.
Missing keys follow the caller's source and target completeness flags. Resource,
path, occurrence, and diagnostic limits are exported as
`I18NEXT_FORMATTER_PARITY_LIMITS`; malformed or over-limit resource trees and
inputs throw, while an over-limit message placeholder list is inconclusive.

This helper does not infer interpolation conventions, compare formatter runtime
options, validate formatter availability, load locale data, or claim runtime,
browser, or CI test evidence.
