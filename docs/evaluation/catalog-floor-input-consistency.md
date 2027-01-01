# Catalog floor input consistency

`reportCatalogFloorCoverage` copies each floor and measurement into an owned
scalar row before indexing it. Input rows must be plain objects with exactly the
documented enumerable data fields; accessors and other non-data shapes are
rejected without invoking getters. Later input activity therefore cannot change
the revision, target or count used for an earlier catalog entry.

The full-catalog consistency test includes a below-target row, attempted changes
to an earlier threshold and count while later rows are inspected, duplicate
identities, and a revision mismatch. It checks canonical entry order and that
the status summary matches the entries. The report remains descriptive: this
does not set production floors or certify milestone acceptance.
