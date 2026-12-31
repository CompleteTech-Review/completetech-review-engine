# Offline license control outcome conflict diagnostics

`analyzeLicenseControlOutcomeConflicts` inspects one existing license control
coverage projection alongside the policy mapping result that supplied its
observations. It groups mapped observations only by exact package name,
package version, control ID, rule ID, and the four policy and standard revision
identifiers. A conflict is reported when the group contains both `matched` and
`unmatched` outcomes. Repeated rows contribute their full occurrence counts;
`undefined` contributes to `unknownCount` and cannot create a conflict alone.

Rules with no mapping are returned individually in `unmappedOutcomes` and never
participate in control groups. Ambiguous mappings are not assigned a control.
Observations from different rules or package versions remain separate even
when they refer to the same control. Results are sorted by code units and are
stable under reordered input observations.

The result carries ScanCode evidence and provenance from the coverage report
independently from policy revisions, provenance, evidence level and evidence.
Caller-claimed policy observations therefore retain their existing
`model_inferred` ceiling; scan provenance does not promote them.

The helper accepts at most 2,000 reviewed package rows and 1,000 total policy
occurrences. It operates only on normalized in-memory projections. It does not
execute OPA, consult policy, verify provenance, read files or access the
network, and it issues no licensing or compliance verdict. The caller remains
responsible for associating the coverage projection with its policy metadata.
