# i18next nested context binding evidence

`checkI18nextNestedContextBinding` compares explicit context bindings on
caller-normalized i18next nesting calls between source and target locales. It
joins normalized nesting occurrences on `(namespace, key, callId)` with the
existing `I18nextContextRequirement` and `I18nextContextNamespaceInventory`
contracts from `i18next-context-coverage.ts`, keeping namespace, key, and call
identity intact.

For each matched call and caller-supplied finite `contexts` set, the checker
resolves source and target context options (`forwarded`, `literal`, `none`, or
`dynamic`) without executing templates or inferring fallback languages. It
reports:

- `context-binding-changed` when a call's explicit context option drifts (for
  example, a literal replacing a forwarded variable or swapped options on
  sibling calls),
- `collapsed-context-variants` when distinct source targets resolve to the same
  target resource key across the supplied context set despite unchanged nesting
  keys,
- `missing-context-variant` when a resolved target key is absent from a complete
  target namespace inventory,
- `unknown-context-variant` and `dynamic-context-binding` (`inconclusive`) for
  incomplete inventories, absent namespaces, missing requirements, or dynamic
  bindings,
- `ambiguous-context-resolution` (`inconclusive`) when multiple requirements map
  one tuple or multiple distinct tuples share one resource key,
- `changed-nesting-target`, `missing-target-occurrence`, and
  `unexpected-target-occurrence` when call structure itself diverges.

Identical keys in different namespaces are isolated. Inputs are strictly
validated and bounded, duplicate call occurrences and namespaces are rejected,
and diagnostics are sorted deterministically with `evidenceLevel: 'static_tool'`
and no translation text. This is offline structural evidence only; it does not
execute i18next or prove runtime behavior.
