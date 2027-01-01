# ModelGuard promptfoo assertion attribution

`assessModelGuardPromptfooAssertions` is a private, offline adapter for
normalized promptfoo assertion results. The caller supplies verified finding
associations inside an authorized installation, repository and head. An
association binds one finding and opaque evidence reference to the evaluation
identity, prompt revision, case and assertion identity. The adapter rejects
scope mismatches and only considers an observation with all four identities
matching exactly. Reused assertion labels therefore cannot cross prompts or
prompt revisions.

A failed assertion contributes reproduced evidence only for its exact
association. A passing assertion and an execution error remain inconclusive.
Conflicting duplicate statuses and duplicate bindings are ambiguous and cannot
promote evidence. The adapter delegates evidence ranking and complete versus
incomplete availability wording to `assessModelGuardCi`, which preserves
stronger existing evidence.

The input schema accepts only opaque identities, normalized statuses, scope,
association metadata and evidence references. It rejects extra fields such as
prompt text or model responses. This module does not authenticate CI, prove the
caller’s association, execute promptfoo, store reports, contact providers or
use customer keys. Live ingestion and caller authorization remain outside this
offline contract.
