# Immutable evidence in feedback acceptance-drop alerts

`detectFeedbackAcceptanceDrops` returns candidates whose evidence remains bound
to the calculation that produced it. Every candidate, its `previous` and
`current` observations, and its `findingIds` array are detached copies and
frozen. A consumer cannot replace or append an affected finding ID or change a
candidate's model, preset, or precision after calculation.

The builder does not freeze or retain caller-owned request arrays or records.
Changing the original findings, signals, runs, or boundaries after the call
does not change the returned evidence. The existing scoring rules, tolerance
comparison, finding attribution, link representation, and delivery behavior
are unchanged.

This is an offline contract for the tenant-scoped alert calculation. It does
not fetch feedback, select a production threshold, verify external links, or
deliver notifications.
