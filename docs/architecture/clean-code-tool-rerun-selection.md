# CleanCode tool rerun selection

`selectCleanCodeToolReruns` evaluates CleanCode report coverage after the caller
selects one execution independently for each supported tool in an authorized
repository and head scope. The caller supplies trusted selected execution IDs,
expected artifact labels with exact tool versions and execution IDs, and report
deliveries grouped by execution ID. Artifact labels can be reused across
executions because they are only compared inside the selected execution for that
tool.

Only deliveries from each selected execution are forwarded to the existing
coverage checker. That checker still requires matching installation, repository,
head, tool and version, tier 1 provenance, and a unique expected artifact. Stale
heads and mismatched provenance do not count; missing selected artifacts leave
coverage incomplete. Input order does not affect the returned selection. Admitted
reports keep the existing `static_tool` evidence level and do not raise evidence
ceilings. Existing absence wording is unaffected because this helper does not
assert that a complete inventory of all CI sources exists.

This contract relies on the caller to authenticate the execution inventory,
select current executions, and establish trusted artifact associations. It is an
offline module tested with synthetic normalized SARIF; it launches no tools and
does not wire into shared exports, live CI ingestion, GitHub, or product
summaries. Native report conversion, production selection authority, and live
wiring remain open for their owners.
