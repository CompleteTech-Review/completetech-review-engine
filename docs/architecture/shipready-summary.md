# ShipReady summary

`createShipReadySummary` presents the existing `computeAgentDecision` and
`deriveWorkflowState` results. Its state, blocking and human-review flags come
from the computed workflow; the narrative and lists do not participate in policy.
The summary lists blocking findings and required work, every reported specialist
with required status and outcome, unfinished optional and required work, and an
exhausted budget. It includes all supplied entries, including those hidden by
workflow precedence. An empty coverage list means none was supplied, not that all
specialists ran. Workflow reasons explain the selected state; they are not a
substitute for the complete blocker and incomplete-work lists.

Input and output use runtime schemas. Untrusted text passes through the publication
sanitizer, which may redact or shorten individual fields; callers must not treat
sanitized labels as identifiers. This pure offline projection trusts the supplied
computed results and does not execute specialists, verify their provenance, publish
anything, or establish M1 readiness. The integrated runtime must supply the trusted
results and apply the summary at its publication boundary.
