# ScanCode and declared license expression comparison

`compareScanCodeDeclarations` is an internal, offline helper that compares caller
declarations with detected ScanCode expressions for the same exact package name and
version. It delegates scan reconciliation to `reconcileScanCodeLicenseInventory`
and normalizes declarations with `normalizeLicenseObservations`, passing the same
explicit license and exception catalogs to both.

Only two successfully normalized expression trees are compared. Equivalent
supported spellings therefore match after normalization; a different tree is
reported as `different`. Missing declarations, conflicting declarations, unknown
or unsupported declaration expressions, and missing, conflicting, unknown or
unsupported scan results have distinct statuses. No result implies legal
equivalence, approval, or a legal judgment. Expressions outside the reviewed
package snapshot are not included.

The result carries the scan provenance and evidence level. As with the inventory
reconciler, caller claimed and model inferred origins remain `model_inferred`;
`executed` is passed through as `static_tool` without independent attestation.
This helper performs no I/O, service calls, policy selection, or license approval.
