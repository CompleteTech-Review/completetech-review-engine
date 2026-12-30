# Empty locale translations

`detectEmptyLocaleTranslations` checks caller supplied required key paths against
decoded i18next resource trees. Namespace identity and every path segment are
matched exactly, so a nested path such as `['menu', 'title']` is distinct from
the literal property `['menu.title']`. The helper does not load resources or
infer i18next fallback behavior.

The caller provides the ordered namespace list, required paths per namespace,
source and target observations with independent completeness flags, and explicit
namespace/path exemptions for intentionally empty placeholders. Exemptions are
reported as `exempt`. A nonblank source and an empty or whitespace-only target
are reported as `empty-translation`. Non-Latin whitespace is handled by
JavaScript's Unicode-aware `trim` behavior. Locations include namespace, source
and target file labels, and path; translation bodies are never returned.

Coverage is `checked` when both required values are strings. It is `unknown`
when an observation is unavailable, a partial resource omits the path, or a
present value is not a string. A key absent from a resource declared complete
does not produce a diagnostic or coverage entry: absent-key reporting remains
the responsibility of the separate resource validator. This check does not
inspect interpolation syntax.

Inputs are plain data with dense arrays and no accessors or symbols. Limits are
exported as `LOCALE_EMPTY_TRANSLATIONS_LIMITS`: 256 namespaces, 512 resource
observations per side, 5,000 required paths and exemptions, 32 path segments,
20,000 tree nodes and diagnostics, and bounded labels, strings, depth, and
aggregate tree characters. Exceeding a limit throws instead of returning
partial evidence. Results use `static_tool` evidence and validator version
`1.0.0`.
