# CleanCode review rubric v0.1.0

The manifest references `clean-code-review-rubric` version `0.1.0`. This bounded
implementation reviews functions and classes for focused responsibilities, names
for clarity, complexity for excessive branching and nesting, duplication for
repeated logic, and code smells including dead code. Describe a concrete location,
impact and improvement, respecting local conventions and uncertainty. Do not report
style preferences without a maintainability consequence.

| Output                    | findingType            | Maximum evidence level |
| ------------------------- | ---------------------- | ---------------------- |
| Simplification suggestion | `simplification`       | `model_inferred`       |
| Duplicated logic          | `duplicate-logic`      | `static_tool`          |
| Complexity warning        | `excessive-complexity` | `static_tool`          |
| Dead code                 | `dead-code`            | `static_tool`          |

These conservative ceilings are engineering choices, not claims about the missing
original specification. The source determines the actual level: a model claim is
`model_inferred`, even when a tool is declared. A static-tool claim needs actual
supporting output. The validator checks the source/level pairing and ceiling, but
cannot authenticate evidence or prove a claim. Missing tools and context are not
clean results. The existing decision engine applies policy; free-text verdicts are
not decisions and model-inferred findings do not block by default.

`architectureQualityContracts['clean-code']` in the model registry exposes the
rubric suffix, provider-facing fields and strict parsing through the existing
`CleanCodeFindingSchema`. It preserves the supplied shared PR context bytes as
the message prefix. The caller must supply the authorized, run-bound artifact
from the shared context builder and treat its content as untrusted. This pure
contract neither configures a provider cache nor connects to the specialist
runtime. The manifest reference is not automatically resolved by the stage.
Original spec sections 12 and 16 are unavailable; owner review of the bounded
interpretation and runtime integration and live cache verification remain open.
