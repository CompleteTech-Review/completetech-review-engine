# i18next formatter option parity

`compareI18nextFormatterOptions` is an internal offline companion to the i18next formatter parity helper. It compares explicit option evidence for required source and target resource keys and returns deterministic diagnostics with `evidenceLevel: 'static_tool'`. It does not execute i18next or formatters, infer locale defaults, inspect translated wording, or claim sandbox integration.

## Accepted grammar

Only the default `{{` and `}}` delimiters are accepted. A placeholder has a variable, a required named formatter, and optionally a parenthesized option list:

```text
{{variable, formatter}}
{{variable, formatter(currency: USD, unit: kilometer)}}
{{- variable, formatter(currency: "USD")}}
```

The optional unescape marker appears before the variable. The only recognized option names are `currency` and `unit`; each may occur once per placeholder. Values are nonempty bare ASCII identifier tokens (`A-Z`, `a-z`, digits, `_`, `-`) or single/double quoted strings without escapes. Commas separate options. Whitespace around grammar tokens is ignored. Option order is irrelevant. Other formatter arguments, nested expressions, duplicate option names, malformed braces, `$t(...)`, and custom delimiters are unsupported.

Occurrences are grouped by exact variable, escaping mode, and formatter. Exact option maps are canceled as a multiset, preserving repeated occurrences. A remaining single occurrence on each side is paired and explicit changed, added, or missing options are reported. If multiple unmatched occurrences remain in a group, pairing would be ambiguous; the helper emits `unsupported-syntax` and marks the comparison inconclusive. Different variables and escaping modes are never paired.

Required-key handling follows the source and target completeness flags. Incomplete missing trees yield `unknown-key` and an inconclusive status. Input trees, required keys, occurrences, and output diagnostics are bounded; malformed trees or inputs throw. The result contains no message text. `static_tool` is an evidence ceiling for this deterministic offline comparison and does not verify integration with the Tier 0 sandbox, i18next runtime behavior, formatter implementations, locale data, or fallback behavior.
