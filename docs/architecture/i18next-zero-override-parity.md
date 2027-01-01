# i18next zero override parity evidence

`checkI18nextZeroOverrideParity` compares normalized i18next lookup resolution between `before` and `after` namespace inventories for retained locales and namespaces when a lookup has a known numeric `count` of `0`. It detects loss of an explicit zero override without requiring every locale or key to define a `zero` variant.

## Supported subset

- Caller-supplied `separators` (`contextSeparator` and `pluralSeparator`) are used to form candidate keys in precedence order:
  - with context: `${baseKey}${contextSeparator}${context}${pluralSeparator}zero`, `${baseKey}${contextSeparator}${context}${pluralSeparator}${ordinaryCategory}`, `${baseKey}${pluralSeparator}zero`, `${baseKey}${pluralSeparator}${ordinaryCategory}`
  - without context: `${baseKey}${pluralSeparator}zero`, `${baseKey}${pluralSeparator}${ordinaryCategory}`
- Ordinary plural selection is supplied by the caller via `pluralSelections` (`locale`, `count`, `category`). No runtime calls to i18next or `Intl.PluralRules` are made, and CLDR rules are never inferred.
- Lookups with no `count` or with a nonzero `count` are ignored.
- Locales whose supplied ordinary category for `count === 0` is `'zero'` are ignored because `zero` is the ordinary plural category rather than an explicit override.
- Namespace isolation is strict: inventories are keyed by `(locale, namespace)`, so identical keys in separate namespaces do not satisfy one another.
- A prior lookup only qualifies if its winning key in `before` is an explicit `zero-override`.
- If a moved explicit zero override still wins in `after` (for example, moving between uncontextualized and context-specific zero keys), no loss is reported.

## Diagnostics and uncertainty

- `zero-override-lost-to-plural-fallback`: `before` won on an explicit zero override and `after` resolved to an ordinary plural category (includes `beforeWinningKey` and `afterWinningKey`).
- `zero-override-lost-unresolved`: `before` won on an explicit zero override and `after` has no matching key in a complete inventory (includes `beforeWinningKey` only).
- `unknown-zero-override`: marks the result `inconclusive` when the `before` or `after` inventory is absent or `complete: false` before a higher-precedence winner is confirmed.
- `missing-plural-selection`: marks the result `inconclusive` when a lookup with `count === 0` has no caller-supplied plural selection for `(locale, 0)`.

Inputs are bounded by entry counts, string lengths, aggregate characters, and diagnostic count. Results are deterministic, versioned, offline structural evidence with `static_tool` as the evidence ceiling, and never accept or emit translation text.
