# Offline fusion call allocation

`allocateFusionCalls` produces a deterministic plan from an ordered selection of
resolved applicable V1 manifest projections (`key` and `fusion`), the complete
resolved mandatory key list, a risk class and disjoint caller-supplied compatible
groups of selected keys. The caller must validate and trust these inputs and bind
them to the same change. Compatibility must hold for every subset of a supplied
group; the allocator does not infer it. It does not determine applicability,
resolve policy, identify aliases, validate full manifests or classify risk.

Selected keys must be unique catalog keys; mandatory keys must be unique and
present in the selection. Candidate groups must be nonempty, disjoint and contain
only selected keys. Duplicate, missing or ambiguous identities reject the entire
plan (`{ ok: false }`), rather than silently losing required work. An explicitly
empty selection and mandatory list are valid. An empty group list means no fusion.

For each compatible group, the allocator removes mandatory agents, DataGuard,
ThreatSentinel, TrustKeeper, ShipReady and manifest-ineligible agents. It passes
the remaining projections and complete mandatory list to
[`evaluateSpecialistFusion`](specialist-eligibility.md). Only its approval of a
low-risk group of at least two produces a fusion call; all other selected agents
receive dedicated calls. Each selected identity occurs exactly once. Calls are
ordered by the earliest selected member; members follow selection order, independent
of candidate group ordering. Results are detached and frozen. Unknown risk keeps
all calls dedicated. ShipReady's dedicated entry represents allocation only, not a
claim that its deterministic policy is a model call.

This module is exported from the `@ctr/core` package entry point and is not wired
into execution. A plan does not authorize or execute work, create prompts, preserve
actual findings or usage attribution, or store results. Runtime integration,
policy provenance, compatible-group decisions, execution and validation in live
systems remain separate work. The original fusion issues remain open for those
outcomes and for separate rubric prompts.
