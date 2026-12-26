# VisualGuard review contract

The manifest on main already defines VisualGuard's scope, evidence sources, severity
mapping and `visual-guard-review-rubric@0.1.0` reference. This offline contract
supplies the review rubric, prompt and structured model response for that reference.

Review changed components and styling against available design rules and related
components. Inspect layouts across evidenced viewport and state conditions, themes,
typography, colors and spacing. Identify concrete mismatches, explain their impact
and location, and recommend a specific correction. Treat missing design rules,
rendered views and CI evidence as unknown; do not invent them or claim a tool ran.

| Actionable output      | Finding type             | Maximum evidence level in this model contract |
| ---------------------- | ------------------------ | --------------------------------------------- |
| Visual inconsistency   | `visual-inconsistency`   | `model_inferred`                              |
| Layout defect          | `layout-defect`          | `model_inferred`                              |
| Design-token violation | `design-token-violation` | `model_inferred`                              |

These ceilings constrain model output, not independent evidence. A model cannot
promote its finding because it sees a claimed tool result in context. Trusted,
matched evidence requires the existing evidence pipeline; model-inferred findings
are advisory by default. The manifest's severity map is unchanged.

`buildVisualGuardPrompt` puts the shared context bytes first and the specialist
instructions afterward. The caller must authorize and bind the context to its tenant,
run and head; the marker check is not authentication. This template does not enable
or prove provider caching. The strict response and finding schemas reject unknown
fields including verdicts and decisions; policy alone computes decisions. The schema
is an isolated model response extension, not a persistence or stage integration.

The current shared stage does not resolve this rubric or validate this extension;
the runtime owner must connect manifest resolution, output validation and authorized
context consumption, and demonstrate provider caching. Baseline tooling, CI
integration, interview rubric and evaluation floor are separate tasks. No live review
was performed. The original spec text is unavailable; this contract does not claim
owner approval or recovery of its exact wording.
