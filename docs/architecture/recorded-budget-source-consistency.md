# One recording for replay and the noise budget audit

Two cases can each publish one inline comment with caps of one and three. Swapping
their publications leaves every comment count and the total cap unchanged, but
reverses which case reached its cap. The [inline noise budget audit](../evaluation/recorded-noise-budget-audit.md)
therefore uses the same private recording for validation and reporting.

The audit checks for one entry per corpus case (1–32), reads each entry by index
once and captures its binding fields. It validates each `{ result, publication }`
pair with `evaluationDocumentDigest` before cloning it and moving to the next
entry. This rejects nested accessors and hidden fields before cloning can read
or discard them. The existing limits apply to each pair independently (131,072
bytes of canonical JSON, 20,000 nodes and depth 16). Wrapper fields and other
cases do not consume that allowance.

[Recorded replay](recorded-evaluation-replay.md) still validates the complete
snapshot, including unique case identities, digests, policy and the partition of
finding occurrences. A failure rejects the whole audit. After replay, the audit
looks up the captured publications by case ID in replay order. It never calls the
source array's `map` or reads a second version of a publication.

This is a sequential copy. Callers must supply a trusted, stable corpus and
configuration and establish the origin of synthetic recordings. Reading an
entry or wrapper field can still run caller code. The audit cannot authenticate
the recording or establish live suggestion quality, precision, cost per PR or
M1 readiness. It makes no change to publishing or release gates.
