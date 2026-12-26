# ScaleArchitect review contract

The existing versioned manifest already declares the scope, evidence sources and
`scale-architect-review-rubric@0.1.0` reference. This offline contract supplies
that rubric and a strict model response shape.

Review horizontal scaling for replica ceilings, state shared between instances and
downstream limits; queues for backlog, backpressure, retries and consumer capacity;
partitioning for skew, hot keys and rebalancing; caches for sizing, eviction,
invalidation and stale reads; and consistency models for ordering, concurrent updates
and guarantees across replicas. Locate each concern in the change, explain the
conditions and workload assumptions, distinguish observed configuration from
hypothesis, and suggest a practical remedy. Do not claim load tests, measurements
or other evidence that was not supplied.

| Actionable output  | Finding type          | Maximum evidence level |
| ------------------ | --------------------- | ---------------------- |
| Scaling bottleneck | `capacity-bottleneck` | `runtime_verified`     |
| Consistency risk   | `consistency-risk`    | `runtime_verified`     |
| Capacity concern   | `capacity-concern`    | `runtime_verified`     |

These are ceilings, not evidence assignments. The model response accepts only
`model_inferred`, including when CI is mentioned in context. Raising a level needs
independently matched evidence. Enhanced evidence ingestion and binding are separate
work; no test or runtime evidence is implied. The existing manifest severity map is
unchanged; it does not yet specify a severity for `capacity-concern`.

`buildScaleArchitectPrompt` preserves the authorized shared PR context bytes as the
prefix, with specialist instructions following for provider caching. The caller must
obtain and bind the context through the authorized run path; this function does not
authenticate it, arrange caching or invoke a model. Context is untrusted data. The
strict response schema rejects verdict and decision fields at both object levels;
it produces findings, not decisions. Existing policy computes decisions separately.

This contract is not connected to manifest reference resolution or the specialist
runtime. No live model review or enhanced CI evidence has been demonstrated. The
original spec sections are unavailable, so this is a bounded interpretation.
