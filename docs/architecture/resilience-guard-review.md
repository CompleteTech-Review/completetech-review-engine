# ResilienceGuard review contract

The existing versioned manifest already declares the six review areas, baseline and
optional CI sources, and `resilience-guard-review-rubric@0.1.0`. This offline
contract supplies that rubric and a model finding extension. The original spec
sections are unavailable; this is an engineering interpretation, not owner approval.

Inspect dependency calls for bounded timeouts and deadlines; retries for limits,
retryable errors and idempotency; backoff for delay and jitter; circuit breakers for
opening and recovery; fallbacks for safe behavior; and partial failures for error
propagation, cleanup and consistent outcomes. Consider cascading retries across
layers. Identify a concrete failure scenario, affected location, impact and remedy.
Treat missing context as unknown and do not claim tests or observations not supplied.

| Actionable output                                                        | Finding type        | Maximum evidence in this model contract |
| ------------------------------------------------------------------------ | ------------------- | --------------------------------------- |
| Unhandled failure scenario, including unsafe fallback or partial failure | `unhandled-failure` | `model_inferred`                        |
| Retry amplification or storm                                             | `retry-storm`       | `model_inferred`                        |
| Missing timeout or deadline                                              | `missing-timeout`   | `model_inferred`                        |

These ceilings apply to model output, not independently verified evidence. Without
CI evidence the feature's documented ceiling is `static_tool`, when assigned by a
trusted source. Matching independently verified test or runtime evidence may support
higher levels through the evidence pipeline; this contract does not ingest or bind it.

`buildResilienceGuardPrompt` places the unchanged shared PR context first so it can
serve as a cached prefix. Its marker check does not authenticate the artifact: the
caller must verify authorization, tenant, run, head and digest. The template does
not configure or prove provider caching. The strict finding extension requires the
agent, open status, model evidence, scenario and recommendation; unknown fields,
including free-text verdicts and decisions, are rejected. Deterministic policy owns
decisions. The shared runtime does not yet resolve this rubric or validate this
extension at its stage boundary; its owner must wire and verify that integration and
provider caching. No live model or CI review was performed. Tier 0 collection,
CI evidence ingestion and evaluation are separate tasks.
