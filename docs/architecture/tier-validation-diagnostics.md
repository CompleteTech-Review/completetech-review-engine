# Pinned tier validation diagnostics

`diagnosePinnedTierCapabilities` provides an offline, structured view of missing
alias and capability evidence for every pinned tier member. Each gap includes
the tier, primary or fallback position, exact `tierInventoryKey`, model ID and
revision. A missing alias is reported once for that assignment; missing
capabilities are reported separately using the tier's current `streaming` and
`structuredOutput` requirements. A shared exact alias can therefore have
different requirements in different tiers.

The diagnostic function always calls `validatePinnedTierCapabilities` as its
final authority. `valid` reflects that validator's outcome, and a rejected
snapshot includes the stable `validation-failed` marker even when there are no
reportable gaps. This preserves failures for malformed input, identity or
fingerprint discrepancies, alias ambiguity and pool independence errors
without returning raw exception text. The function does not mutate registry
state or activate assignments.
