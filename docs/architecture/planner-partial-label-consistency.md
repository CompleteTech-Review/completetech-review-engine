# Planner partial label consistency

`projectPlannerPartialStatus` reads `input.plan` only when projecting the
receipt via `projectPartialWriteReceipt`. It then derives object kind ordinals
from `[...receipt.verified, ...receipt.pending, ...receipt.remaining]`, which
preserves the approved plan order captured by that receipt without re-reading
`input.plan`.

This prevents a changing `plan` accessor (different ordering or object kinds on
a subsequent read) from producing mismatched ordinals, `undefined` labels or
counts that disagree with the rendered comment. The public interface, bounded
display limit of eight entries per section, raw-key suppression and offline
projection scope are unchanged.
