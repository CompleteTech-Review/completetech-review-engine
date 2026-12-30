# Offline design token fallback evaluation

`evaluateDesignTokenFallbacks` consumes caller-normalized token inventories and
usage fallback chains. It calls `validateDesignTokenReferences` to resolve each
primary and reference candidate using the existing exact-key, per-theme alias
rules. A resolved primary is `primary`; the first resolved reference is `fallback`;
an explicit literal is `literal-fallback`; a complete set of unusable candidates is
`exhausted`. Missing themes, incomplete inventories, and unsupported candidate
syntax produce `uncertain` because the static input cannot establish runtime
selection.

Fallback indices are zero-based and source file and line are retained for the
selected candidate or uncertain syntax. Literal contents are validated as input but
never returned. Duplicate usage coordinates are deduplicated when their chains
match, while conflicting chains are rejected. Results are deterministic and input
is not mutated. Candidate and total input sizes are bounded.

This is static-tool evidence about normalized references only. It does not parse CSS,
model browser fallback semantics beyond the supplied normalized chain, render styles,
or assert accessibility. It does not modify or replace the existing reference
validator. Input extraction, theme completeness, trusted execution, and evidence
correlation remain caller responsibilities; this helper alone does not establish
runtime or visual correctness.
