# Loop read deduplication

`compareLoopReadDeduplication` compares two caller-normalized inventories. Each
observation names a stable loop identity, a stable read-site identity within that
loop, the source location, an explicit caller-owned key identity, an explicit
query identity, whether the read is known repeated, and whether deduplication is
known, present, or absent. Nested loop identities must include enough context to
keep distinct loop instances separate. The caller supplies complete snapshots
only when the inventory covers the whole revision.

A diagnostic is emitted only for a retained loop and site when the caller
identifies the same key and query across revisions, records deduplication as
present before and absent after, and marks the later read as repeated. Different
key identities, changed query identities, unknown repetition, and unknown
deduplication state do not establish a loss. Query text is not used to infer key
identity or query equivalence. Stable identities, repetition evidence, and the
meaning of the deduplication step are caller responsibilities.

Inventories are limited to 10,000 sites. Identities and names are bounded,
source paths are validated, lines must be positive safe integers, and duplicate
loop/site pairs or contradictory names for one loop are rejected. Incomplete
inventories return an inconclusive diagnostic. Output ordering is deterministic
by loop/site identity.

Every result is `model_inferred`. This offline comparison does not inspect or
execute code, prove runtime repetition or query consistency, measure resource
use, or decide whether caching is safe. Any caching recommendation requires
separate consistency and invalidation information, which this input does not
contain.
