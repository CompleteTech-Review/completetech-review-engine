# Offline probe context shortfall bands

`buildProbeContextShortfallBands` derives a context capacity breakdown from
`validateProbeRequirementBatch`. It groups by the complete pinned target tuple
(`modelId`, `modelVersion`, `connectionId`, and `connectionVersion`) and emits
one sorted band per distinct requested token count. Each band lists all affected
aliases and separates verified, missing, and observed insufficient context
checks. Equality with the requested context count is sufficient.

An observation is missing when the validator cannot select exactly one matching
receipt for the pinned target or the receipt has no context measurement. An
observed measurement below the requested count is insufficient. Duplicate or
contradictory receipts remain missing according to the batch validator; the
helper never combines them. Revisions are independent even when model or
connection identifiers match.

Context bands describe only context checks. The result also retains the exact
batch `validation`, its authoritative `satisfied` value, and a sorted list of
unresolved structured output and tool call checks. A verified context band does
not imply that its alias or the complete batch is ready. This helper is a
read-only diagnostic and does not change admission, routing, or activation.

The helper inherits the tenant-scoped input contract and validation limits of
`validateProbeRequirementBatch`. It performs no authentication, registry access,
provider call, or state mutation, and validation errors propagate unchanged.
