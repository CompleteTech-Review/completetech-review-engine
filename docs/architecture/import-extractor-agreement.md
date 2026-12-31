# Offline import extractor agreement

`compareImportExtractorAgreement` checks whether decoded dependency-cruiser and
Madge projections describe the same local directed import graph. The caller
provides a full expected Git revision and one exact repository-relative file
scope, along with the decoded outputs. The helper normalizes those outputs with
`normalizeDependencyCruiserInventory` and `normalizeMadgeImportGraph`; it does
not execute either tool, resolve imports, access a repository, or decide which
extractor is correct.

## Comparison

The dependency-cruiser repository inventory must exactly match the requested
scope. Madge's revision must match the expected revision, and every Madge module
must be inside the scope. The dependency-cruiser output is bound to the supplied
revision by the caller: its input format has no revision field. The result keeps
both source names and the expected revision for attribution.

For available complete inputs, the helper reports missing modules independently
from missing directed edges, including edge source and target. Empty import
lists retain isolated modules. Duplicate imports are collapsed for comparison,
input order does not affect results, and external dependency-cruiser entries do
not enter the local graph. Reversed edges remain distinct. A differing graph
does not establish which extractor is accurate.

Incomplete dependency-cruiser extraction, missing report modules, unresolved
local dependency-cruiser entries, incomplete Madge extraction, unresolved Madge
targets, stale Madge revisions, and scope mismatches return an unavailable
comparison with no graph-difference claims. Malformed inputs outside these
incompleteness cases are rejected. The adapters retain their existing bounds of
1,000 modules/files and 10,000 dependency entries.

The existing `compareImportCycles` algorithm remains the cycle oracle. It can be
used with equivalent complete normalized graphs to validate cycle results; this
does not infer the correct graph when extractors disagree.

## Offline limits

This is a static-tool comparison of caller-supplied decoded data. It does not
authenticate that either tool ran, prove the dependency-cruiser output belongs
to the supplied revision, validate extraction configuration or file coverage
beyond the explicit scope checks, or establish runtime behavior. Trusted
orchestration must select the revision and scope and authenticate provenance.
