# Model evaluation case links

`correlateModelEvaluationCases` accepts only authorized, normalized and redacted
promptfoo or DeepEval case summaries. It is a pure adapter: it does not execute
evaluations, access customer credentials, or infer evidence from aggregate scores.

The bounded inventory (at most 1,000 findings and 1,000 cases) is strict. Every
case must match the caller's installation, repository and head; every finding
must match that head. Duplicate suite/case identities and duplicate finding IDs
are rejected. Input schemas exclude prompt text, completions and evaluator
explanations, and errors do not include rejected values.

A case supports a finding only when suite ID, case ID, prompt revision and model
revision all match exactly. Its outcome must be `reproduced` and
`independentlyVerified` must be true. Passing, inconclusive, unverified and stale
revision summaries do not promote evidence. Each finding is then passed to
`assessModelGuardCi`, which retains existing evidence-level ordering and
produces sanitized card and summary text. A failing score alone has no matching
case identity and cannot promote a finding.

The result includes only finding IDs, evidence levels, opaque evidence
references and fixed status messages. It contains no prompt, completion or
evaluator explanation. Authorization of the summary source and independent
verification of the reproduced outcome remain caller responsibilities; this
function validates the supplied shape and correlation, not the truth of those
claims.
