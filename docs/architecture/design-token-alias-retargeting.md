# Offline design token alias retargeting

`compareDesignTokenAliasRetargeting` is an internal `@ctr/evidence` helper. It
compares caller-normalized token inventories and reports retained usages whose
alias chains resolve in both complete revisions but terminate at different token
keys. It does not inspect token values or infer a visible design regression.

Themes are identified by exact, case-sensitive names. Token keys and aliases use
the same exact-key, same-theme reference convention as
`validateDesignTokenReferences`. A token without an `alias` is terminal. An
alias can point to a key declared later in the inventory. Theme names and token
keys must be unique within their inventory. A usage is identified by
`(theme, file, line, key)`; duplicate coordinates are deduplicated.

For each usage, both revisions are resolved independently. Different terminal
keys produce `terminal-retargeted` with the theme, original usage coordinates,
and both terminal keys. Equal terminal keys produce no diagnostic, even when
intermediate aliases changed. If resolution cannot establish both terminals,
`unresolved-chain` identifies one side and distinguishes an unknown theme,
incomplete theme, missing reference, or alias cycle. That case is not reported
as a confirmed retarget. Cycle references identify the repeated key; missing
references identify the absent key.

Diagnostics are sorted by serialized usage coordinate, so input ordering does
not affect output. The helper copies no caller data and performs no I/O, tool
execution, shared export, or CI action.

## Input limits

- At most 500 themes and 20,000 tokens per revision.
- At most 5,000 usages.
- Labels and keys are non-empty strings up to 1,024 characters.
- At most 1,000,000 combined label characters.
- At most 1,000,000 combined resolution steps across both revisions.
- Duplicate theme or token identities and invalid lines are rejected.

Inventories are caller-normalized snapshots. `complete: true` is an input
assumption, not authenticated proof that a source inventory is complete. This
comparator only establishes alias identity changes from the supplied data. It
does not establish that users see a visual change or that a review/tool ran.
Its output is raw static analysis evidence and has a `static_tool` ceiling only
when a trusted runtime authenticates and binds complete inputs and execution.
This helper does not itself assign evidence levels or provenance.
