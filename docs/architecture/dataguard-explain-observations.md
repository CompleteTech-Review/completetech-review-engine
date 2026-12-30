# DataGuard EXPLAIN observations

`assessDataGuardExplainObservations` is an offline adapter for redacted EXPLAIN
observations. Each observation contains an opaque evidence reference, exact query
identity, reviewed migration revision, database fixture identity, exact head, an
estimated or executed marker, and a bounded list of allowlisted plan signals. Its
strict schema rejects SQL, bind values, arbitrary plan text and unknown fields.

The caller supplies a separate trusted binding for the query identity, migration
revision, fixture, finding, head, result and execution confirmation. The adapter
requires current-head scope and an exact match on query, revision, fixture and
head; a different query in the same migration cannot support the finding. An
estimated observation can raise evidence only to `test_reproduced`. An executed
observation reaches `runtime_verified` only when its trusted binding confirms
execution and says it reproduced this finding. Missing or nonmatching bindings,
passing results and inconclusive results cannot raise the finding. Assessment is
delegated to `assessDataGuardEvidence`, preserving its finding-level and
incomplete-collection behavior.

This helper does not authenticate the caller's binding, prove that a plan belongs
to a query, establish that a migration was reviewed or a fixture is representative,
or ingest evidence. The caller must authorize the repository and installation,
verify the binding and current head, and establish collection completeness. Live
ingestion, credentials, public exports and publication are unchanged. No database
was run; this implementation and its focused tests use synthetic offline inputs.
