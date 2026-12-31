# Offline design token deprecation comparison

`compareDesignTokenDeprecations` is an internal `@ctr/evidence` helper for detecting
changed-file usages that resolve to deprecated design tokens. Callers provide
normalized theme inventories and resolved `deprecated` metadata for each token in
both revisions. A token may alias another exact, case-sensitive key in the same
theme. The helper walks each usage path and reports the first deprecated token it
encounters.

Each usage has a caller supplied stable `usageId`. Identities must be unique within
each revision and are compared across revisions regardless of file line movement.
Findings use the head usage's theme, file, line and original key. A deprecated head
usage is `new-use` when its identity was absent before, `newly-deprecated` when the
same identity previously resolved without deprecation, and `preexisting` when its
path was already deprecated. An unresolved before path cannot establish that a
deprecation is new and produces `unresolved`.

Unknown themes, incomplete inventories, missing references and alias cycles are
unresolved. Incomplete inventories never establish a clean result. Theme-specific
declarations are resolved independently. Findings and inventory summaries have
deterministic ordering; duplicate usage identities and duplicate theme or token
keys are rejected. Inputs are not mutated.

The contract accepts no token values. Results contain token keys and source
locations as metadata, but do not copy or expose raw token values. The helper
performs no I/O and returns diagnostics with an evidence ceiling of `static_tool`;
it does not authenticate inputs, establish inventory completeness, run a sandbox or
map findings into a trusted runtime. Those integrations remain caller
responsibilities. Package exports are unchanged.

## Input limits

- At most 500 themes and 20,000 tokens per revision.
- At most 5,000 usages per revision.
- At most 1,024 characters per label and 1,000,000 total label characters.
- At most 1,000,000 combined alias resolution steps across both revisions.

Malformed, duplicate or oversized input throws without returning partial results.
