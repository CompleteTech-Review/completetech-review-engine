# i18next nested reference namespace fit

`compareI18nextNestingNamespaceFit` compares caller-resolved static nested
references from a source locale with key presence in a translated locale. The
caller supplies normalized namespace inventories, explicit source and translated
locale IDs, source-resolved edge targets, and the ordered namespace candidates
for each lookup. Each candidate order must end with the namespace of the
resolved source target; this supports explicit namespace overrides without
inferring i18next defaults or fallback settings.

The translated lookup is scoped to the requested translated locale and only the
namespaces declared for that edge. A key found in an earlier candidate is
reported as `shadowed-target`, even if an identically named key also exists in
the intended namespace. If all declared candidates are known complete and no
candidate contains the target path, the result is `missing-target`. A hit in the
intended namespace is `unchanged`. Key paths are arrays of exact segments, so
namespaced and nested identities remain distinct.

Dynamic references and lookups whose source or translated inventory is
incomplete are `inconclusive`. Duplicate namespace declarations, duplicate key
declarations, and duplicate edges are rejected. Inventory, key, and edge order
do not affect the sorted checks. Results carry `evidenceLevel: 'static_tool'`.

The helper does not parse translation syntax, execute i18next, load resources,
choose fallback language policy, or perform cycle detection. The caller must
supply trustworthy normalized inventories, completeness claims, resolved edges,
and namespace orders. Static key presence does not establish translation
quality or runtime behavior.
