# i18next nested call multiplicity

`compareI18nextNestingMultiplicity` compares finite parsed source and target
i18next nested message call observations to detect duplicated, dropped, or added
invocations even when the set of referenced keys is unchanged.

Calls are grouped by message identity (`namespace`, `keyPath`), resolved target
(`namespace`, `keyPath`), and canonicalized argument binding. Object keys in
argument bindings are sorted lexicographically, `-0` is normalized to `0`, and
omitted arguments are equivalent to `{}`. Call order is ignored, while distinct
argument bindings for the same target key remain separate groups. Each static
finding reports exact `expectedCount` and `observedCount` along with sorted
`sourceProvenance` and `targetProvenance`.

Dynamic targets (`kind: 'dynamic'`), unresolved namespaces
(`kind: 'unresolved-namespace'`), and incomplete parses (`sourceComplete: false`
or `targetComplete: false`) are reported as `unknown` with explicit reasons and
preserved provenance. Messages affected by uncertainty do not claim definitive
`unchanged`, `repeated-call`, `dropped-call`, or `added-call` outcomes;
unaffected messages remain checked when both parses are complete.

The helper enforces explicit locale isolation between `sourceLocale` and
`targetLocale`, rejects malformed or non-finite input and sparse arrays, and
enforces resource limits on observations, calls per message, binding shape, and
total characters. Results carry `evidenceLevel: 'static_tool'`.

This module does not expand translation text, evaluate templates, parse raw
translation files, or claim runtime rendering behavior.
