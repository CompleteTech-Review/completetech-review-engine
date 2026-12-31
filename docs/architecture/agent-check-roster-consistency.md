# Per-agent check roster consistency

Optional check creation and resume planning use the same roster capture helper.
It reads the enabled setting, run identity, head SHA, dashboard origin and every
specialist by array index once, validates the dense roster and stores immutable
records before deriving requests or matching confirmations. Custom array iterators
cannot hide entries, and changes made while a writer call is pending cannot alter
subsequent requests.

Only enabled, completed specialists can be created or resumed. Disabled defaults,
failed specialist treatment, and uncertain write reconciliation remain unchanged.
Offline tests cover changing getters, omitted iterator entries, duplicate and sparse
rosters, mutation during creation, and planner confirmations. Aggregate publication
and public check naming remain outside this behavior.
