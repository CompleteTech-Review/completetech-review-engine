# Audit and diagnostics preview

`/dashboard-preview/audit` is an independent, read-only example using fictional,
local fixtures. It has no session, API, live data, export or retry action. The
existing dashboard preview provides the return destination; the audit route can be
visited directly. Its table explicitly displays time, actor, action, repository,
and delivery and run identifiers; the linked sections show only the matching
fixture identifiers, status and repository. Raw fixture details and payloads are
not rendered. The fixture is not an authorization or redaction boundary for real
records and must not be replaced with live data without a separate design.

Actor, action and repository are exact fixture values combined with AND. Optional
UTC timestamps use `YYYY-MM-DDTHH:mm:ss.sssZ` and the interval is `[from, to)`;
empty fields mean no constraint. Repeated query values, unknown choices, invalid
timestamps and reversed or empty intervals produce an error and no results.
Only filtered events have diagnostic sections, including on empty or invalid
queries. This does not establish access to real audit history, delivery diagnostics,
or the completeness of the feature; authorized live integration and its security
boundary remain future work.
