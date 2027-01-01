# i18next fallback shadowing

`detectI18nextFallbackShadowing` checks whether the first resolved local
translation along a caller-supplied ordered locale chain drops required
interpolation variables that a later fallback locale still supplies. It is
offline, deterministic, and internal to `@ctr/evidence`. Results are attributed
as `static_tool` and never include translated message bodies. The helper does
not choose application defaults, load resources, execute i18next, or alter
package exports or policy.

## Explicit inputs

The caller must supply:

- `localeChain`: a non-empty, ordered, duplicate-free array of locales from
  highest priority to last fallback. Duplicate or cyclic chains throw.
- `sourceLocale`: the locale containing the required interpolation contract.
- `namespaces` and `requiredKeysByNamespace`: the explicit namespaces and key
  paths to evaluate. Output is sorted deterministically by namespace and path,
  independent of inventory or key input order.
- `inventories`: parsed namespace inventories with explicit
  `namespacesComplete` and per-resource `complete` flags.
- `resolution`: explicit `interpolation` delimiters (`prefix` and `suffix`) and
  `emptyValuePolicy` (`'treat-as-present'`, `'fall-through'`, or
  `'uncertain'`). No defaults are assumed.

## Supported subset and diagnostics

Only the default `{{` and `}}` interpolation delimiters with bare variable
names (with optional leading `-` for unescaped output) are supported. Variable
order and repeated identical placeholders are ignored. Escaping mode is part of
variable identity, so `{{name}}` and `{{- name}}` remain distinct.

Diagnostics keep outcomes separated:

- `fallback-shadowed`: the first resolved local translation drops a required
  variable that the next usable fallback locale in `localeChain` still supplies.
  Includes `locale`, `file`, `fallbackLocale`, `fallbackFile`, `variable`,
  `escaping`, `fallbackKind` (`'direct'` for distance `1`, `'transitive'` for
  distance `> 1`), and `fallbackDistance`.
- `missing-variable`: the first resolved local translation drops a required
  variable that no later usable fallback supplies.
- `missing-key`: no locale in `localeChain` contains the required key when all
  checked inventories are complete.
- `missing-source-key`: the required key is absent from a complete
  `sourceLocale` inventory.
- `unsupported-syntax`: non-default delimiters, nested `$t(...)` calls,
  formatters, malformed braces, or non-string leaves.
- `uncertain-resolution`: missing or incomplete inventories for the source,
  candidate, or fallback locale; empty or whitespace-only values under
  `emptyValuePolicy: 'uncertain'`; or unparseable syntax in a fallback lookahead.

Empty and whitespace-only strings (`value.trim().length === 0`) are both treated
as empty values under `emptyValuePolicy`.

## Limits

Input sizes, nesting depth, character counts, variable counts, and diagnostic
counts are bounded by `I18NEXT_FALLBACK_SHADOWING_LIMITS`. Malformed objects,
duplicate locales in `localeChain`, duplicate namespace or inventory records,
missing explicit settings, and over-limit inputs throw.

This helper does not evaluate plural or context fallback suffixes, namespace
fallback arrays, `returnNull` runtime flags, custom formatters, resource
loading, or live browser/CI evidence.
