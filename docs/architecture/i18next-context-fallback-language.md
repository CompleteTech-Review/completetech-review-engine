# i18next context fallback language evidence

`compareI18nextContextFallbackLanguage` compares two caller supplied availability
snapshots (`before` and `after`) over one ordered list of lookup candidates. Each
candidate names its exact locale, namespace, optional context and resolved key.
The first available candidate wins; an unresolved candidate before that winner
makes that side inconclusive. Candidate order represents the caller's configured
lookup precedence, including namespace and locale fallback.

The caller must resolve candidate keys using its i18next configuration and
provide availability observations for each snapshot. The helper does not infer
separator settings, fallback configuration, dynamic keys, or resource values.
Exact duplicate candidates are deduplicated, preserving the first candidate and
its observations. A fallback-language selection is attributed to a missing
requested-locale contextual candidate only when locale, namespace and key match
the selected candidate. `sameLanguageGenericBypassed` is true only when a
matching generic candidate in the requested locale occurs after that missing
context candidate and before the selected candidate.

Inputs reuse the i18next context coverage limits: candidate count is capped by
`maxKeysPerNamespace`, each string by `maxStringLength`, and aggregate candidate
text by `maxTotalCharacters`. Output contains candidate metadata only and never
resource values. Results carry a `static_tool` evidence ceiling. This is an
offline comparison of caller claims: it does not run i18next, authenticate
inventory completeness or provenance, establish actual runtime behavior, or
claim CI execution.
