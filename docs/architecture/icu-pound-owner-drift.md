# ICU pound owner drift

`compareIcuPoundOwnerDrift` is an internal offline comparison over normalized
FormatJS message observations augmented by local explicit pound nodes. Each node
has its source location and the full branch path that contains it. Callers also
provide explicit source to target branch correspondences, so sibling order does
not affect region matching and locale-specific branch labels are not guessed.

For each pound node, the helper walks its branch path through the corresponding
FormatJS argument tree and records the nearest enclosing `plural` or
`selectordinal` argument. Intermediate `select` branches do not replace that
owner. Within each explicitly matched message region, owner occurrences are
compared as multisets; repeated pound nodes therefore retain their multiplicity.
A changed owner reports source and target locations. Textual `#` characters
without an explicit pound node, including escaped literal text, do not enter the
comparison.

Missing or duplicate branch correspondences, ambiguous paths, unsupported or
unavailable observations, and changed pound counts produce an inconclusive
result rather than an ownership guess. Callers must establish correspondence;
this helper does not infer it from labels or source locations. Input bounds reuse
`FORMATJS_PARITY_LIMITS`.

The check consumes already normalized local observations and never parses or
formats message text, runs a translation, interprets offsets or CLDR rules, or
judges linguistic quality. `static_tool` describes the evidence method, not
runtime or locale correctness.
