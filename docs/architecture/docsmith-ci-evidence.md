# DocSmith CI evidence projection

DocSmith's existing manifest names external link checks, TypeDoc, Sphinx and example
tests as enhanced evidence. Shared normalizers and scoped upload admission already
exist, but do not connect those reports to a DocSmith review. The offline
`evaluateDocSmithCi` projection accepts a complete, trusted snapshot for one
installation, repository and full head SHA. It rejects mixed scopes and Tier 0.

A caller must establish authorization, current head, snapshot completeness, tool
provenance, outcome and the exact finding link independently. A finding ID in an
untrusted report is not such proof. Null and unrelated links cannot promote a
finding. Only a failed, matching test or runtime observation can raise its level;
static annotations, passing checks and unrelated evidence cannot. An existing
level is never lowered. The output includes card and summary text for absence;
a complete empty snapshot is required to assert that no CI evidence exists.

`evaluateDocSmithSnapshot` is a separate review-wide adapter. The caller supplies
an independently trusted installation and repository scope and head on every
finding; the adapter checks each against the snapshot before matching opaque IDs.
It also checks every evidence record against the snapshot, including when there
are no findings. Complete snapshots delegate to `evaluateDocSmithCi`, preserving
its projection and keeping existing complete-only callers intact. Incomplete
snapshots do not promote levels and report that CI evidence availability is
unknown on every card and in the summary. These checks validate consistency, not
the caller's authority or the truth of its trust assertions.

This is an offline projection, not a deployed ingestion or publishing path. It
does not collect, normalize, authenticate or reconcile reports, prove a test
reproduced a finding, discover checks or establish snapshot completeness. The
integration owner must connect verified normalized records and independently
established finding links, wire the output into actual cards and summaries, and
verify the result with customer CI. Upload admission's current-head authority and
operator provisioning remain prerequisites; the companion Action is maintained
separately. Existing check annotations are static evidence and cannot by themselves
establish a reproduced test or verified runtime observation.
