# FrontendForge JUnit finding attribution

`evaluateFrontendCi` accepts a complete, already authorized snapshot of normalized
JUnit reports and findings. Report IDs, finding IDs, and both IDs on every match must
be strings containing at least one non-whitespace character. IDs remain opaque: the
evaluator does not trim or normalize them, and report and finding references use exact
string equality.

A match names one report and one test case index. Test names do not participate in
correlation, so same-named cases in Vitest and Jest reports remain independent. Only a
failed or errored test at the explicitly linked index raises a model-inferred or
static-tool finding to `test_reproduced`. Passed cases do not promote findings, and
stronger existing evidence is preserved. Malformed links, unknown IDs and out-of-range
indexes raise `NormalizationError`.

This remains an offline projection. Its caller must establish report provenance,
complete current-head scope, and the finding-to-test relationship. It does not accept
uploads or infer attribution from test names, paths, or unrelated CI evidence.
