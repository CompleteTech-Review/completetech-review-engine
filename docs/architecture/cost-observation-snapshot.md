# Cost observation input snapshots

`baselineCostEvidenceReport` validates each mapping and each observation row with
`evaluationDocumentDigest`, then copies each row to a JSON snapshot before
aggregation. Validation and copying happen one row at a time, so the evaluation
document size limit applies to each row. This follows the recorded evaluation
document convention that accepts plain JSON data only. Accessors, serialization
hooks, sparse arrays, non-finite numbers, proxies, and other non-JSON values are
rejected before they can change during serialization.

Aggregation reads only those validated snapshots. Optional committed and reserved
amounts therefore cannot disappear as JSON `null`, and a hook cannot substitute a
different repository, pull request, case, or amount. Valid zero actual cost stays
zero. Existing exact replay handling, partial coverage reporting, distinct review
run identities, and preset group separation remain part of the cost report.

This is input discipline for the offline report. It does not add pricing, billing,
database access, or live baseline evidence.
