# ResilienceGuard CI evidence

The ResilienceGuard manifest already names Toxiproxy, Chaos Mesh, Litmus and
fault-hook tests as optional CI sources; the model rubric is limited to model
inferences. `assessResilienceGuardCi` adds an offline projection alongside that
rubric. It accepts a bounded normalized snapshot from an Action, alert or check
run, scoped to a tenant, installation, repository and current head. The caller
must independently authorize each source and verify provenance, tier, outcome,
freshness, completeness and explicit correlation to the finding. A report's own
finding identifier or a green check does not establish any of these facts.

A complete snapshot may raise a finding only when a correlated test reproduced
its failure or a correlated runtime observation was verified. Stronger existing
evidence is retained. References are deduplicated. Unrelated, passing,
inconclusive and context-only observations do not raise a level. Incomplete
snapshots cannot raise a level and report unknown availability; a complete empty
snapshot says no CI evidence is available. A nonempty snapshot with no match
says none supports this finding, not that CI did not run. Card and summary text
are supplied together. Completeness must cover the relevant sources.

This projection does not execute chaos tools, authenticate or ingest reports,
change blocking rules, or publish cards. The existing [upload boundary](evidence-uploads.md)
accepts SARIF only and has a current-head/storage race to address before
activation. Integration owners must build and verify trusted normalization,
source discovery and finding correlation, and bind current heads. Runtime and UI
owners must wire the projection and its wording into reviews and presentation;
Action maintainers must verify uploads and integration owners must test live
GitHub sources. End-to-end ingestion and presentation remain open.
