# Cost observation input snapshots

`baselineCostEvidenceReport` validates the complete mappings and observations
collections with `evaluationDocumentDigest` before converting either collection
to a JSON snapshot. This follows the recorded evaluation document convention:
plain JSON data only, with accessors, serialization hooks, sparse arrays,
non-finite numbers, proxies, and other non-JSON values rejected before they can
change during serialization.

Aggregation reads only those validated snapshots. Optional committed and reserved
amounts therefore cannot disappear as JSON `null`, and a hook cannot substitute a
different repository, pull request, case, or amount. Valid zero actual cost stays
zero. Existing exact replay handling, partial coverage reporting, distinct review
run identities, and preset group separation remain part of the cost report.

This is input discipline for the offline report. It does not add pricing, billing,
database access, or live baseline evidence.
