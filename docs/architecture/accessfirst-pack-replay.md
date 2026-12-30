# AccessFirst ESLint pack replay

The replay test joins `runToolPackReport` to
`mapExecutedEslintAriaEvidence` through the runner's ingestion callback. A
synthetic pack declares ESLint `10.15.0` with the `eslint-json` normalizer; a
recording executor returns JSON bytes and the trusted checkout root. The
callback consumes those exact bytes, the runner's changed-file list, root and
Tier 0 provenance, then applies the supplied versioned WCAG mapping.

The test checks the normalized source path and line, WCAG criterion, mapping
version, tool-pack receipt, snapshot and head binding, and the `static_tool`
Tier 0 ceiling. An exact tool-version mapping mismatch leaves a located rule
unmapped with no WCAG criteria. An accepted ESLint report containing a
diagnostic without a source line returns `incomplete` coverage and counts the
unlocatable result. A selected version that disagrees with the pack declaration
is rejected before the executor or ingestion callback runs.

Incomplete coverage means the adapter could not account for every normalized
active diagnostic. A clean run would mean only that the report contained no
actionable diagnostics for this adapter to map; it would not establish WCAG
conformance. Neither state proves accessibility properties beyond the supplied
static rules. Evidence remains Tier 0 `static_tool`, and the result has no
success or clean-review claim.

This synthetic replay verifies wiring and boundaries offline. Real ESLint
execution, WCAG policy ownership, CI promotion and changes to the shared runner
remain outside this work.
