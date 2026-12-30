# Executed ESLint evidence for AccessFirst

`mapExecutedEslintAriaEvidence` connects the existing bounded ESLint JSON
normalizer to `mapAriaRuleEvidence`. It is an internal, offline adapter. Its
caller supplies report bytes, an authenticated `TrustedToolProvenance`, the
checkout root, changed lines and a versioned mapping snapshot. Provenance must
identify ESLint at Tier 0. Tool identity, version, execution status and evidence
level are never accepted from report fields.

The normalizer applies its existing JSON, path, result and changed-line limits.
Absolute file paths are accepted only when they are beneath the supplied clean
checkout root. The adapter sends only active, nonfatal diagnostics with a rule
ID and source line to `mapAriaRuleEvidence`. Its exact tool-version lookup keeps
mapped and unmapped rules distinct. Unmapped rules have no WCAG criteria and do
not represent a pass. Mapped evidence remains Tier 0 `static_tool`.

Malformed or invalid reports return incomplete coverage with the normalizer's
fixed error reason and no mapped diagnostics. Valid results lacking a rule ID
or source line, including parser errors, are counted as unlocatable and make
coverage incomplete; those results are not sent to the mapper. The output has
no WCAG success or clean-review field. Complete coverage means this adapter
could account for all normalized active results, not that the code conforms.
An empty report or zero diagnostics does not establish WCAG success.

The caller remains responsible for authenticating the execution and pin,
binding report bytes, checkout root and changed lines to the reviewed commit,
and supplying an authoritative reviewed mapping snapshot. This adapter adds no
mapping policy, tool execution, sandbox activation, ingestion or UI behavior.
Accessibility properties beyond static rule findings retain their existing
evidence ceilings.
