# JourneyWise review contract

The manifest on main already declares the JourneyWise scope, tiered evidence
sources and `journey-wise-review-rubric@0.1.0`. This offline contract supplies
that rubric and a structured model response; it does not establish that the
manifest reference is resolved by the shared runtime.

Review the changed journey using the available context. For navigation, inspect
wayfinding, destination labels, backtracking and continuity. For forms, inspect
input guidance, validation, submission and recovery without losing work. For
onboarding, inspect first-use guidance and the path to the first meaningful
outcome. For interaction flows, inspect step order, transitions, progress and
reversibility. Inspect loading, empty and error states for clear feedback and
an actionable next step. Cite an affected location, describe the user impact and
suggest a concrete correction. Treat missing context as unknown; do not invent
user research, analytics, tests or execution results.

| Actionable output  | Finding type         | Maximum evidence level |
| ------------------ | -------------------- | ---------------------- |
| Friction point     | `workflow-friction`  | `runtime_verified`     |
| Missing feedback   | `missing-feedback`   | `runtime_verified`     |
| Confusing workflow | `confusing-workflow` | `runtime_verified`     |

These are ceilings, not evidence assignments. The response schema accepts only
`model_inferred`; in particular, model text or the presence of CI evidence does
not promote a finding. Independently verified matching evidence is required for
higher levels. Gathering and binding customer CI evidence is separate work.
The existing severity map is unchanged; the new type does not imply a severity
or a policy decision.

`buildJourneyWisePrompt` preserves the shared PR context as the initial bytes,
followed by the rubric. The caller must obtain and authorize the run-bound context;
the marker check is not authentication. This template does not configure or prove
provider caching. Context is untrusted data. The strict response schema rejects
unknown fields including verdicts and decisions. Policy, not model free text,
computes decisions. This isolated contract is not connected to manifest reference
resolution or stage validation, so a runtime owner must integrate it and verify
provider caching and end-to-end decision handling. No live review was performed.
The original specification sections are unavailable; this is a bounded engineering
interpretation, not verification of their exact wording.
