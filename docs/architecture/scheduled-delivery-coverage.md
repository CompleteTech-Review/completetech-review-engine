# Scheduled delivery listing coverage

`startDeliverySchedule` accepts the same optional completeness-aware listing reader
as `sweepDeliveries`. When present, the schedule uses that reader for the app whose
totals are being collected and supplies the sweep with an empty complete listing for
the other app. This keeps each app's totals isolated while avoiding an unnecessary
second read of the real reader. The array-returning `list` path remains available to
existing callers when no completeness-aware reader is supplied.

A partial or failed listing contributes unavailable work only to its app. The
other app is still processed and reports its own totals. Each interval continues to
use the five-minute cadence, skip ticks while a sweep or its metric writes are
pending, and let `stop` drain the active run. Metric names and their bounded app and
outcome labels are unchanged.

Focused fake-clock tests exercise a partial review listing followed by a complete
interval, a delayed read spanning a skipped tick, and stopping while the final
metric is pending. These tests verify local scheduling and accounting behavior only.
They do not activate the service or establish live GitHub, persistence, or exporter
behavior.
