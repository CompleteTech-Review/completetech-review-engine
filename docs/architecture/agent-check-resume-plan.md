# Per-agent check resume planning

`planAgentCheckResume` takes the authorized specialist roster, prior writer
confirmations, the last uncertain agent, and an explicitly complete inventory of
app-owned checks. A completed specialist is confirmed only when the check identity
matches the run and specialist, including name, external ID, head SHA, and dashboard
URL. Conflicting or duplicate inventory identities remain unresolved. An uncertain
agent absent from inventory also remains unresolved because a lost response does
not prove the write failed.

The planner returns confirmed and unresolved agent IDs plus only the completed
specialists that have no prior confirmation, no matching inventory entry, and no
uncertain send. The caller may pass this remainder to `createPerAgentChecks`; an
incomplete inventory is rejected. Disabled checks, skipped agents, and failed or
missing specialists never enter the plan. Aggregate checks and publication are
outside this planner.

Focused offline tests cover recovery after a lost second response, cancellation
before a later create, conflicting and absent remote identities, disabled checks,
skipped and failed specialists, and feeding the safe remainder to a recording
writer without repeating confirmed creates. No live GitHub request or production
publication is exercised.
