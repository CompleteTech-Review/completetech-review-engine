# REUSE move metadata loss

`evaluateReuseMoveMetadataLoss` compares caller-normalized REUSE observations for
two explicitly supplied file inventories. The caller supplies a trusted rename map;
each source and destination may occur once and must exist in its corresponding
inventory. Paths are exact and case sensitive. The helper does not infer identity
from similar names, so an unrelated deletion and addition remain unrelated.

License and copyright flags are compared independently for each mapped file. A loss
is reported only when the earlier observation is true and the later observation is
false. This measures effective observed coverage, so a new declaration that leaves
the later flag true preserves coverage. Missing observations are unresolved even
when an inventory is complete; incomplete reports therefore never turn unobserved
files into confirmed loss.

Both observations must identify the same REUSE tool and version. Their origin and
tool version remain in the result, and either non-executed origin makes the combined
evidence level `model_inferred`. Diagnostics are sorted deterministically and capped
at 200 while retaining the total count. The helper runs no scanner and makes no
compliance or legal conclusions.
