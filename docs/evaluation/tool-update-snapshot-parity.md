# Tool update snapshot parity

The offline tool update gate compares each baseline and candidate receipt by case
ID, expected finding count, clean classification, case snapshot digest, and reviewed
head digest. Case and head digests must each be 64 hexadecimal characters and must
match for the same case. Receipt result digests may differ because they describe the
evaluation output, not the input snapshot being compared.

Case order does not affect parity. A missing, duplicated, malformed, or changed case
snapshot or reviewed head makes that tool's comparison unavailable. Each changed
tool is evaluated independently, so a sibling with matching evidence retains its
precision comparison while the overall update fails if any changed tool lacks valid
parity.

The gate still checks offline receipt and inventory bindings supplied by its caller.
It does not authenticate provenance or establish that the caller's bindings are
independently trusted.
