# i18next dangling nesting analysis

`analyzeI18nextDanglingNesting` checks statically resolved nesting references
from translations retained between caller supplied base and head inventories.
Key identity uses the locale, namespace, and exact key path segments shared with
the i18next nesting cycle checker. A literal period in one segment remains
distinct from multiple nested segments.

The caller supplies the ordered candidate keys for each static reference,
including any fallback candidates that the caller has already resolved from
its configuration. A reference is reported only when its source remains, its
first candidate existed in the complete base inventory, every candidate is
absent in head, and every candidate locale is marked complete in head. This
avoids reporting gaps that existed before the change and avoids treating
unseen keys in a partial locale inventory as missing. Multiple references are
evaluated independently. Dynamic references remain uncertain.

This helper does not load translations, parse nesting expressions, interpret
i18next options, or choose a fallback policy. Candidate order and locale
coverage are caller assertions; the result does not verify them. The bounded
input sizes are declared by `I18NEXT_DANGLING_NESTING_LIMITS`. Results carry
`evidenceLevel: 'static_tool'` and apply only to supplied snapshots and
references.
