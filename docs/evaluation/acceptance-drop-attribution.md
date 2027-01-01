# Acceptance drop attribution

`attributeFeedbackAcceptanceDrops(request)` in
`packages/evaluation/src/acceptance-drop-attribution.ts` adds transition counts
to the existing `detectFeedbackAcceptanceDrops` candidate decision. It reuses
the request's tenant, findings, trusted run metadata, signals, observation
timestamps and threshold options. Only groups that already qualify as alert
candidates are returned, keyed by agent, preset, provider and model revision.

Each transition records its previous and current state (`accepted`, `rejected`
or `undetermined`), count and finding IDs. First decisions are transitions from
undetermined to accepted or rejected. Reversals are accepted to rejected or
rejected to accepted. Before emitting a breakdown, row counts must equal the
candidate's previous accepted, rejected and undetermined counts, and column
counts must equal its current counts. A failed reconciliation omits that group.

Signals are interpreted by the existing precision scorer, including its
idempotency, timing, user actor, reopen and reversal rules. Finding IDs and
counts are returned; feedback text is never included. Missing preset, provider,
model or model revision metadata cannot produce an acceptance-drop candidate,
so no breakdown is emitted for those groups.

This is an offline calculation over the caller-supplied cohort. Its evidence is
limited to the supplied tenant-bound findings, signal history, trusted run
metadata and the two observation boundaries. It does not establish production
signal completeness, choose an alert threshold or send notifications.
