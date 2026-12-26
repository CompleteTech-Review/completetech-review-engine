# FrontendForge review contract

The manifest on main already declares the frontend scope, tiered evidence sources,
severity defaults and `frontend-forge-review-rubric@0.1.0`. This offline contract
supplies the associated rubric, prompt and finding extension; declarations alone do
not run evidence tools or resolve a rubric.

Review the changed code against the available context, identify the triggering
conditions and user impact, cite the affected location and recommend a concrete
correction. Distinguish observations from hypotheses and do not invent execution,
requirements or evidence. Examine:

- Components: prop and event contracts, composition, conditional branches and defect-prone behavior.
- State management: ownership, mutations, stale closures, asynchronous updates and consistency.
- Hooks and lifecycle: dependency lists, subscription cleanup, initialization and unmount behavior.
- Rendering: conditional, loading, empty and error states, identity and unintended repeated work.
- Routing: navigation, route parameters, transitions and state across route changes.
- Client-side data: fetch and cache handling, errors, cancellation, stale responses and race conditions.

| Actionable output                                                 | Finding type             | Maximum evidence level in model output |
| ----------------------------------------------------------------- | ------------------------ | -------------------------------------- |
| State-management bug                                              | `state-management`       | `model_inferred`                       |
| Lifecycle or hook defect                                          | `lifecycle-defect`       | `model_inferred`                       |
| Component or rendering defect                                     | `component-defect`       | `model_inferred`                       |
| Framework-specific correction, including routing or data handling | `framework-specific-fix` | `model_inferred`                       |

The ceilings apply to this model-output contract, not to independently corroborated
findings. A CI result or tool name in the context does not promote a model claim;
matching trusted evidence must be assigned by the evidence pipeline. Model-inferred
findings are advisory under default policy. The strict finding extension requires
FrontendForge attribution, open status, a mapped type and an actionable recommendation;
the strict response envelope rejects unknown fields, including verdicts and decisions.
Policy determines decisions independently of free text.

`buildFrontendForgePrompt` places the shared PR context unchanged in the first
message, followed by the rubric, allowing a shared cached prefix. The marker check
does not authenticate the context: the caller must verify tenant, run, head, digest
and authorization. The template does not configure or establish provider caching.

The shared stage does not resolve this rubric or validate this extension; its output
contract and the manifest's `specialist-finding` identifier still need runtime-owner
integration. Provider caching and an end-to-end review remain unproven. Tier 0 and
customer CI ingestion, the interview rubric and evaluation floor are separate tasks.
The original specification sections have not been verified; this is a bounded
engineering interpretation, not an owner decision or a claim of source recovery.
