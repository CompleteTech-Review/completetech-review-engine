# Design token dependent usage impact

`findDesignTokenDependentUsages` is an internal, offline helper in `@ctr/evidence`.
It takes the normalized `DesignTokenInput` inventory and a bounded list of explicitly
changed `(theme, key)` pairs. It reports declaration-level potential impact only; it
does not inspect screenshots, parse CSS, render themes, or apply brand policy.

The helper builds one reverse alias index inside each exact, case-sensitive theme.
For each changed token in a complete theme, it walks the reverse index to find direct
usages and usages that reach the changed key through aliases. Every potential impact
includes the usage coordinate and an ordered path from the used key through aliases
to the changed key. Identical usage coordinates and changed pairs are deduplicated;
diagnostics are sorted deterministically.

Incomplete themes produce `incomplete-theme` because their inventory cannot establish
reachability. A changed key absent from a complete theme produces `missing-reference`;
a changed key whose alias chain cycles produces `alias-cycle`. A missing theme is
reported as `unknown-theme`. These states remain separate from confirmed potential
impacts. Missing-reference behavior for declarations is intentionally limited to the
explicitly changed key; this helper does not replace `validateDesignTokenReferences`.

Inputs are validated before results are returned. Limits are 500 themes, 20,000
tokens, 5,000 usages, 5,000 changed pairs, 1,024 characters per label and 1,000,000
combined label characters. Alias and reverse-index traversal share a 1,000,000 step
budget. Oversized or malformed input throws without returning partial results.
Inventories and usage declarations are read only and no I/O is performed.

The output is a raw impact trace, not a finding or evidence claim. It establishes
potential impact from the supplied declarations only; inventory completeness and
input provenance must be established by the caller.
