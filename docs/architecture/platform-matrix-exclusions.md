# Actions platform matrix exclusions

`assessPlatformMatrixExclusions` reconciles an explicitly approved browser and
operating-system matrix with an already expanded Actions job list and terminal
job observations. It does not parse workflow files or evaluate Actions
expressions. Callers supply normalized inputs and remain responsible for
authorization, provenance, matrix expansion, and current-head verification.

## Reconciliation

- Approved combinations are unique `(browser, operatingSystem)` pairs.
  Explicit exclusions are recorded with their caller supplied reason and cannot
  overlap approved combinations.
- Expanded jobs are linked to combinations by stable `jobId`. Jobs outside the
  approved set remain visible in `unexpectedJobs`; they do not create coverage
  or finding evidence. Duplicate IDs make their implicated combinations
  ambiguous.
- A terminal observation counts only when verified and bound to the current
  `headSha`. A combination with no expanded job or no verified terminal
  observation is `missing`. `skipped`, `cancelled`, and conflicting duplicate
  observations are separately reported. These states make coverage incomplete.
- A failure reaches `assessPlatformScoutEvidence` only through a verified
  association matching both the exact job ID and its browser/OS combination.
  Success never promotes evidence. Stale heads are rejected.

The assessment reports missing coverage as unknown or incomplete; it does not
claim a runtime result for absent, skipped, cancelled, or conflicting legs.
Actions job names are not identity: different matrix axes can share a display
name without being joined together.

## Trust boundary and limits

This is an offline projection. The caller must establish that the expanded
matrix is the intended Actions matrix, that observations came from the actual
workflow run, that job IDs and conclusions are authentic, and that the head is
current. `verified` and association flags are caller assertions, not
cryptographic checks. The helper does not contact GitHub, inspect workflow
expressions, execute browsers, or change CI. Browser project coverage remains
available through [`platform-matrix-coverage`](platform-matrix-coverage.md).
