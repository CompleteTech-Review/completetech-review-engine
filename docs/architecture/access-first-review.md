# AccessFirst review contract

The existing AccessFirst manifest declares the five review areas, Tier 0 static
semantics and WCAG mapping, Tier 1 axe, pa11y and keyboard/focus evidence, and a
versioned rubric reference. Its interview rubric already exists separately. This
review contract is a proposed offline definition for that reference; manifest
validation alone does not resolve it.

| Finding type | Review questions and examples                                                                                | Maximum evidence level |
| ------------ | ------------------------------------------------------------------------------------------------------------ | ---------------------- |
| `semantics`  | Are landmarks, headings, controls and labels meaningful and associated? (1.3.1, 4.1.2)                       | `static_tool`          |
| `aria`       | Are roles, names, states and relationships valid and appropriate? (4.1.2)                                    | `static_tool`          |
| `keyboard`   | Can all controls be reached and operated without a keyboard trap? (2.1.1, 2.1.2)                             | `test_reproduced`      |
| `focus`      | Is focus visible, ordered and restored after dialogs or navigation? (2.4.3, 2.4.7)                           | `test_reproduced`      |
| `contrast`   | Do text and relevant UI components meet applicable contrast requirements in rendered states? (1.4.3, 1.4.11) | `test_reproduced`      |

Cite the applicable WCAG success criterion, describe the affected location and
user impact, and suggest a concrete remediation. These examples are prompts for
review, not proof of a violation or a complete WCAG conformance audit. Static
analysis cannot establish rendered contrast or keyboard behavior. Absence of CI
evidence is not a pass. A model observation stays `model_inferred`, including
when it mentions a tool; a trusted caller must establish that any higher-level
source actually ran, relates to the finding and belongs to the run. The caps are
contract limits, not automatic evidence promotions. Tier 0 permits model and
static evidence for semantics and ARIA; keyboard, focus and rendered contrast
claims accept model observations or Tier 1 reproduced tests, not static-tool
evidence. Static warnings must not be reported as verified behavior claims.
Tier 2 has no declared tools.

`AccessFirstFindingSchema` adds finding type, WCAG criterion identifiers,
remediation and source/tier metadata to the shared finding schema. It rejects
unknown fields, mismatched levels and evidence above each type's cap. Syntax
validation cannot establish the accuracy of a WCAG reference, the finding or its
source. Decisions remain the responsibility of deterministic policy; free-text
verdicts are rejected at the decision input boundary, and model-inferred findings
are advisory under the default policy.

`accessFirstPrompt` places the exact shared PR context first, followed by the
specialist instructions, so a compatible provider can cache the shared prefix.
The caller must authorize and verify the artifact. This template does not itself
request or prove a cache hit. The current opt-in specialist stage only supports
its fixed generic instruction and generic findings, and the manifest declares
`specialist-finding` while that stage requires `findings`. Runtime owners must
resolve the rubric and output contract, integrate and validate this extension,
and test provider caching and the real evidence handoff. No live execution or
full original-spec conformance is claimed; the original sections are unavailable.
