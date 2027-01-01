# VisualGuard visual baseline correlation

`assessVisualBaselineCorrelation` is an offline adapter from normalized visual
comparisons to the existing VisualGuard evidence projection. It binds comparisons
to the authorized installation, repository and current head, plus the story,
viewport and baseline revision selected independently for the review. A comparison
for the same story at another viewport or against another baseline is not
forwarded. Reusing a head SHA from another repository is rejected.

Finding association and CI execution arrive as separate records. The caller must
independently confirm the comparison-to-finding association and establish trusted
CI execution, source and tier before constructing those records. Only a
reproduced comparison with all bindings in agreement can raise the finding to
`test_reproduced` or `runtime_verified`; a passing comparison establishes
availability without raising a finding. No image bytes, screenshot URLs or raw
tool output enter the adapter or its result. It does not collect screenshots,
call vendors, compare pixels, or introduce difference thresholds.

The adapter delegates card and summary wording to the existing VisualGuard
assessment. Complete empty evidence reports that no current CI visual evidence is
available; incomplete discovery reports availability as unknown. The existing
projection and this adapter are offline components, not wired into live VisualGuard
ingestion, runtime, dashboard or publication. Action and GitHub integration owners
must supply and verify normalized comparisons, baseline selection, trusted CI
execution and independent finding associations before live evidence claims are
supported.
