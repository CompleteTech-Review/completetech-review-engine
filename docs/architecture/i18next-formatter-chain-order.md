# i18next formatter chain order

`compareI18nextFormatterChainOrder` compares explicitly required corresponding
string leaves from decoded source and target i18next resources. It is an offline,
deterministic static check. Results carry `evidenceLevel: 'static_tool'` and
diagnostics expose only the key path, variable, escaping mode, and formatter
names; message bodies are never returned. No formatter is executed.

The supported syntax uses the default `{{` and `}}` delimiters and a variable
optionally followed by comma separated bare formatter names, such as
`{{amount, trim, number}}`. The unescape prefix may precede the variable. Names
are case sensitive. Formatter chains are compared as a multiset independently
for each variable and escaping mode: placeholder order is ignored, order within
each chain is significant, and duplicate chains retain their counts. A reversal
therefore reports a missing source chain and an added target chain, even when
the same names occur on both sides.

Custom delimiters, nested `$t(...)` calls, formatter options or arguments,
malformed braces, and other unsupported syntax produce `unsupported-syntax` and
an `inconclusive` status. Missing keys use the source and target completeness
flags. Resource, path, formatter-chain, occurrence, and diagnostic limits are
exported as `I18NEXT_FORMATTER_CHAIN_ORDER_LIMITS`; invalid resources and paths
throw, while unsupported or over-limit message syntax is inconclusive.

This check does not infer interpolation settings, validate formatter
availability, execute i18next, load locale data, or establish runtime, browser,
or CI test evidence.
