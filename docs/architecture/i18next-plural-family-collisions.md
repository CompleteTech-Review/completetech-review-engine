# i18next plural family key ownership

`checkI18nextPluralFamilyCollisions` compares caller decoded, per locale and
namespace key inventories with explicitly declared i18next plural families.
Each family supplies its locale, logical namespace, exact base key and optional
context. The caller also supplies that locale's cardinal categories and the
configured key and context separators. The helper does not infer base keys from
underscores or supply locale rules.

For each family and supplied category, the checker forms the configured
concrete key. Context families use the context separator before the context and
the key separator before the plural category. It then groups distinct family
identities that resolve to the same present key in the same locale and concrete
namespace. Exact repeated declarations are deduplicated. Locale and namespace
boundaries remain separate. Optional namespace fallback lists let a logical
namespace resolve against its declared inherited resource namespaces.

Missing category data and absent or incomplete namespace inventories produce
inconclusive diagnostics. These indicate that a clean ownership result cannot
be established from the supplied data. Results and diagnostics are ordered
deterministically, inputs are bounded, and every result has a `static_tool`
evidence ceiling. The helper consumes decoded data only; it does not load
resources, execute i18next, prove the configured runtime fallback behavior, or
establish translation quality or CI evidence.
