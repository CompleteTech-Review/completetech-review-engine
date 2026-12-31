# Event identity in tenant audit exports

An advancing cursor can still return a retained event twice. During one
[tenant audit export](audit-export.md), the exporter tracks the exact event IDs
from [captured rows](audit-export-row-consistency.md) across all fetched pages.
A repeated ID makes the entire result `unavailable`, even if the projected fields
agree. The caller receives no events from that read.

The exporter checks IDs before applying the time range or [optional filters](audit-export-filters.md).
It checks the whole fetched page, including rows after the first excess match.
Distinct IDs with tied timestamps keep their reader order. The scan limit bounds
the set to at most 10,000 IDs. The exporter reads no extra pages to look for
overlap, so it cannot detect overlap beyond the scan or guarantee a database snapshot.

The existing verified tenant administrator requirement and `[from, to)` interval
still apply. The exporter leaves raw `details` unread. This change adds no route,
grant, or storage change. Live export and disclosure scope still need owner approval.
