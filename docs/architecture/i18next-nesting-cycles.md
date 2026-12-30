# i18next nesting cycle analysis

`analyzeI18nextNestingCycles` finds cycles in a bounded graph of normalized
i18next resource keys. The caller supplies the inventory and explicit nesting
edges produced by a trusted static parser. A key identity is the tuple of
locale, namespace, and key path; equal paths in different locales or
namespaces are distinct.

## Resolution assumptions

The parser must resolve each statically known nesting reference to the exact
locale, namespace, and key path it targets. This helper does not interpret
i18next options or infer default namespaces, fallback locales, fallback
namespace behavior, or resource loading order. Dynamic references are reported
as uncertainty, and a static edge whose target is absent from the inventory is
also uncertain. Set `complete` only when the supplied inventory is known to
contain every relevant key. An incomplete inventory is uncertain even when no
cycle is found. Edges whose source key is absent from a partial inventory are
skipped and make the result uncertain; an absent source in a complete inventory
is invalid input.

Strongly connected components with more than one key and self references are
cycles. Each result includes the sorted component and a closed, deterministic
witness path. Input record and edge order do not affect the result. The helper
does not parse raw translation syntax, execute translation calls, load
resources, or check plural families.

Inputs are bounded by `I18NEXT_NESTING_CYCLE_LIMITS`; invalid shapes are
rejected and exceeding a resource limit throws. Results carry
`evidenceLevel: 'static_tool'` and describe only the supplied static graph.
