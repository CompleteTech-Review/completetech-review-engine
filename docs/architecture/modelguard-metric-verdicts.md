# DeepEval metric verdicts for ModelGuard

`assessModelGuardDeepEvalMetrics` is a private, offline adapter from normalized
DeepEval metric observations to the existing `assessModelGuardCi` projection.
Each observation is joined to a caller-authorized finding association by case
identifier, evaluator revision and metric identifier. The association also fixes
the repository and head, threshold, threshold direction, finding, evidence
source and opaque evidence reference. Wrong installation, repository or head
associations are rejected before assessment.

For `higher_is_better`, a score below its bound threshold is a confirmed failure;
for `lower_is_better`, a score above its bound threshold is a confirmed failure.
Equality passes in both directions. Scores and thresholds must be finite, and
the result's direction and threshold must exactly match the trusted association.
Evaluation errors, absent scores, mismatched semantics and conflicting duplicate
observations remain inconclusive. Repeated identical observations collapse to
one result. Results without an exact trusted association cannot affect findings.

The accepted schemas are strict and retain only opaque identifiers, normalized
numbers, status, and binding metadata. Prompt text, model responses, credentials
and evaluator reasoning are not accepted or copied. The adapter delegates finding
promotion, evidence reference projection, and empty-evidence card and summary
messages to `assessModelGuardCi`. It does not authenticate the association,
execute DeepEval, access customer keys or establish that a caller's trust decision
is correct. Live customer CI integration remains open.
