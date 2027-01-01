# Workflow transform UTF-8 text round-trip

`transformWorkflowContext` now validates that both source text and redactor
output are well-formed UTF-16 before truncating or computing lineage metadata.
Previously, truncation avoided splitting a valid surrogate pair at the cut, but
isolated high or low surrogate code units in source text or redactor results
were silently replaced with `U+FFFD` during UTF-8 encoding.

Malformed source text is rejected during schema validation with the existing
`invalid_transform` error before checking bindings or invoking any redactor.
Malformed redactor results are rejected with the existing `redactor_failed`
error before truncation or metadata generation. Neither error includes input
or redactor text.

Because validation rejects isolated surrogates before truncation and truncation
never splits a valid surrogate pair, every accepted output string is exact
under UTF-8 encoding and decoding. Explicit `U+FFFD` replacement characters,
empty output, adjacent supplementary characters and multibyte BMP characters
remain accepted. Character budgets, redaction policy and lineage metadata
format are unchanged.
