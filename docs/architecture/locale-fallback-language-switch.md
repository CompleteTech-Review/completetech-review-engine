# Locale fallback language switches

`compareLocaleFallbackLanguageSwitches` compares two caller supplied, normalized
locale inventories and explicit fallback orders. For each requested locale,
namespace, and exact key path, it resolves the first string value in the order
for the base and head snapshots. A diagnostic is emitted only when both lookups
resolve, the requested locale has no direct value, and the first fallback
language changes. A value found earlier in both orders stays unchanged even if
later candidates move. Keys are exact property segments, so nested paths and
literal dotted keys remain distinct across namespaces.

The caller supplies complete locale lists, per-snapshot `localesComplete` and
`resourcesComplete` declarations, explicit ordered candidate arrays for every
requested locale, and resource observations with individual completeness flags.
A missing resource is treated as absent only when `resourcesComplete` is true.
A missing key in an incomplete resource, or an unsupported non-string value,
makes that key's resolution `unknown`; the comparator does not infer what the
resource contains. Every candidate must appear in that snapshot's normalized
locale list. The requested locale itself must appear in each fallback order.

Diagnostics are deterministic and contain only the requested locale, namespace,
exact key path, candidate locales and file labels. Translation values are never
returned. Results are capped at `static_tool`. The comparator is internal to
`@ctr/evidence` and performs no I/O or runtime lookup.

Inputs are plain data with dense arrays and no accessors or symbols. Bounds are
exported in `LOCALE_FALLBACK_LANGUAGE_SWITCH_LIMITS`: 256 requested locales,
512 locales and resources per snapshot, 256 namespaces, 5,000 required keys,
32 path segments, 1,024 characters per label, 20,000 tree nodes and 1,000,000 aggregate characters per resource,
and 20,000 diagnostics. Malformed input and limit violations throw instead of
producing partial evidence. Inputs are not mutated.

The supported subset is explicit fallback orders over already decoded
namespace trees with simple string values. This helper does not execute a
sandbox, change policy, load or authenticate inventories, connect to live
systems, infer default language preference, or assess translation quality.
