# i18next nesting target drift

`analyzeI18nextNestingTargetDrift` compares the nested destinations of matching
resource keys in two explicitly selected locales. The caller supplies normalized
resource identities and references resolved by a trusted static parser. Owners
match by namespace and key path; destinations compare by namespace and key path
after their locale has been aligned to the corresponding selected locale.

Reference order is ignored, while repeated references remain significant. Key
paths are arrays of opaque segments, so a literal dot inside one segment remains
distinct from multiple path segments. Diagnostics contain the owner, target
identities, and source locations only; message text is neither accepted nor
retained, and expressions are never executed.

Both locales and namespaces must be explicit. The helper does not infer default
namespaces, fallback locales, fallback namespace behavior, resource loading
order, or aliases. A dynamic reference, incomplete inventory, missing target,
or target resolved outside its corresponding selected locale makes the result
uncertain. A key missing from either side of a partial inventory is not compared.
No drift claim is made for an owner with unresolved references.

Inputs are bounded by `I18NEXT_NESTING_TARGET_DRIFT_LIMITS`; malformed inputs
are rejected and resource limit violations throw. Results are static evidence
only and do not claim runtime i18next behavior.
