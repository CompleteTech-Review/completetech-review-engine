# i18next context coverage evidence

`checkI18nextContextCoverage` compares explicit contextual requirements with a caller supplied target inventory. A requirement names its namespace, base key, optional context, and exact `resourceKey`. The caller resolves that resource key using its configured i18next separators and key handling; the checker does not infer separators, supported contexts, fallback behavior, or translation meaning. An omitted context checks the base key itself.

The target is an inventory per namespace. `complete: true` means the listed keys are the complete target namespace inventory, so an absent required key is reported as `missing-context-variant`. An absent namespace or an incomplete inventory yields `unknown-context-variant` and an `inconclusive` result. A base key does not satisfy a contextual requirement unless the caller explicitly supplies the same key as that requirement's `resourceKey`. The checker treats keys as opaque strings, including literal periods.

When multiple distinct namespace/base/context requirements resolve to the same namespace and resource key, the mapping is ambiguous. The checker emits one `ambiguous-key-mapping` diagnostic for the mapping, skips deciding coverage for those requirements, and marks the result inconclusive. Exact duplicate requirements are deduplicated. Diagnostics are sorted deterministically and contain no translation values.

Inputs have fixed bounds for requirement count, namespace count, keys per namespace, string length, aggregate characters, and diagnostic count. This is offline structural evidence with an evidence ceiling of `static_tool`; it does not execute i18next or establish runtime fallback behavior, translation quality, or CI results.
