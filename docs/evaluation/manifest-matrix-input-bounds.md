# Manifest matrix input bounds

`evaluateManifestRegressionMatrix` applies the 1,000-item limit to each input
collection: changed keys, candidates, conformance outcomes, evaluation pairs and
bindings. It checks collection lengths before cloning or reading their entries,
then processes the bounded cloned collections. An oversized collection fails
with the existing `{ status: 'failed', entries: [] }` contract.

Sparse arrays are rejected by the cloned-input validation. Ordinary missing or
duplicate rows remain represented in per-key diagnostics as `missing_evidence`.
The limit permits 1,000 changed keys and up to 2,000 receipt inputs for grouped
validation. The matrix remains independent of the single-document digest size
limit because its evidence is processed as multiple bounded receipts.
