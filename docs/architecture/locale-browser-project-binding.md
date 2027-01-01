# Locale browser project binding

`assessLocaleBrowserProjectBinding` is a bounded offline adapter over
`assessLocaleRerunEvidence`. It binds normalized associations, attempt inventory,
and observations to trusted Playwright project ownership, selects one requested
project, and delegates only that project's records to the existing locale rerun
assessor.

Every ownership record and report record must match the input installation,
repository, and head. Ownership project identifiers must be unique, the requested
project must have exactly one ownership record, and every project named by an
association, attempt, or observation must have an ownership record. These checks
prevent same-named cases and attempt identifiers in separate projects from
joining. Locale, direction, tool, and final-attempt behavior remain enforced by
the delegated assessor. Availability and evidence references are calculated from
the selected project's records alone.

The input limits ownership to 100 projects, associations to 1,000, and attempts
and observations to 2,000 each. This is a projection over normalized records; it
does not read browser reports, launch browsers, contact CI, establish ownership,
authenticate records, verify artifact provenance, or prove that the snapshot is
complete. The caller must supply trusted ownership and independently establish
authorization, provenance, current-head status, and completeness.
