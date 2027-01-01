# Mixed manifest gate replay

The `manifest-mixed-gate-replay` Vitest case reuses the offline
`evaluateManifestRegressionMatrix` gate with recorded-reference receipt fixtures.
It submits five changed specialist keys together: one comparable pass, one
precision regression, one absent receipt pair, one failed conformance result,
and one pair with a different model configuration. The matrix fails and reports
each state on its corresponding key. The test also evaluates each entry as a
single-key matrix and compares the two comparable precision verdicts directly
with `comparePrecision`.

The replay repairs one issue at a time. Restoring the regressed score still
leaves missing evidence, failed conformance and a noncomparable pair. Restoring
the receipt pair, then conformance, then comparable configuration leaves the
gate failed after each intermediate step; it passes only after the final repair.
The measured precision decline is 0.2. Version 1 tolerance `0.19` rejects that
decline, while `0.21` accepts it; both policies remain explicit inputs to the
gate. Reversing all five input collections produces the same result. Replacing
the `access-first` binding with `data-guard`'s otherwise valid binding makes
only `access-first` missing evidence, demonstrating that a receipt binding
cannot be borrowed across specialist rows.

These are synthetic, internally consistent recorded-reference fixtures. They
exercise aggregation, comparison, repair order, input ordering, tolerance
versioning and local binding behavior without network access. They do not
authenticate fixture provenance, establish that a specialist actually ran,
prove performance on live GitHub data, or enable a CI required check. Selecting
production thresholds and required-check settings remains an owner decision.
