# DocSmith external link results

`evaluateDocSmithExternalLinkResults` projects an offline normalized external link
inventory onto existing DocSmith findings. Each finding and check is joined by the
opaque finding ID, exact repository relative source path and line, and opaque
destination ID. The caller must already have authenticated the installation,
repository, head, report provenance and inventory completeness. Checks with a stale
head or another repository are rejected. This helper does not authorize the caller.

A broken result is labeled `verified-broken` only after that exact identity match.
Skipped domains, transient timeouts, restricted resources, unresolved redirects and
successful checks remain separate outcomes. Duplicate checks with the same outcome
and source are collapsed. The caller's evidence source is retained on each result;
static tool evidence never raises a finding to test reproduced or runtime verified.
An unavailable inventory reports unknown availability, while an available empty
inventory says plainly that no external link evidence is available on both cards
and summary.

The schema accepts no URL, query, response body or redirect target. This projection
does not fetch links, follow redirects, establish that a remote resource is broken,
or infer runtime verification from static reports. A caller must provide a trusted
normalized inventory and stable identities; production ingestion and connection to
live DocSmith cards remain integration work.
