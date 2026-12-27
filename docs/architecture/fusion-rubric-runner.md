# Offline fusion rubric runner

`runFusionRubrics` runs an already selected group through one injected turn. The
caller supplies full V1 manifests, the trusted low-risk classification and the
complete resolved mandatory list for the same change; an explicit empty list
means no agents are mandatory. The runner parses each manifest and rechecks
`evaluateSpecialistFusion`, which already enforces known identities, eligibility,
per-agent attribution, isolation and the protected specialists. Before this work,
that core gate existed but did not execute a fused turn or separate rubric prompts.

Each selected agent must have exactly one nonempty rubric whose reference matches
its manifest's pinned key and version. The request has one shared context and
separate agent-keyed rubric sections with ownership instructions. The UTF-8 size
of the complete JSON-encoded request is limited to 256 KiB; this is a byte bound,
not a model token budget. No input is truncated. The turn receives the optional
abort signal, is called at most once, and its result or failure is returned as-is.
An already aborted signal prevents a call; an in-flight turn must honor the signal.

This offline boundary assumes authentic registry manifests, rubric content and
policy from its caller; schema validation cannot establish provenance, rubric
integrity, policy completeness or change binding. It does not select groups,
resolve references, authorize execution, provide a model, enforce provider token
budgets, split responses, verify output attribution, retry, or run mandatory agents.
No live service or shared export is changed. Production integration and proof of
per-agent findings remain future work.
