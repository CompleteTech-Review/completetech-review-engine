# History and conclusion consistency

`projectResultHistory` captures the supplied authoritative head once and reads
primitive fields from each result once. Validation, stale labeling, the current
result map, and the displayed history all use those same captured values. It
traverses required agents and result rows by array index, so custom iterators
cannot skip a required agent or a later current blocker. A stale success remains
visible in history but cannot satisfy missing current work. Existing result
precedence, duplicate current agent rejection, and accepted SHA-1/SHA-256 formats
are preserved.

This is an offline projection over caller supplied input. The caller must still
supply the authenticated scope, complete history, required agents, and
publication-time authoritative head; this change does not add persistence, UI,
GitHub access, or publication authorization. No live integration or concurrent
publication check is exercised here.
