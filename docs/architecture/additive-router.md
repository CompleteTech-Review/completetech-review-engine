# Additive routing decisions

<!-- ctr-key: CTR-E07-F05-T02 -->

`evaluateAdditiveRouter` from `@ctr/core` computes the [routing floor](routing-floor.md)
from the supplied change classification, conditions and effective policy. It accepts a
caller-supplied proposal with a nonblank justification, optional additions and optional
nonnegative integer depth. The selected list is the sorted union of the floor and eligible
additions, and depth is the greater of the floor and proposed depth. A malformed or absent
proposal leaves the floor and its depth intact and records a null justification. Valid
justification is trimmed and returned in the decision even when no addition is eligible.
The caller determines eligibility independently of the proposal.

For a recognized dependency bot without an authorized full request, additions and proposed
depth are suppressed. The bot floor, matching conditions and policy requirements remain
selected. A valid proposal's justification is still returned. A full request must satisfy
the same trusted identity, permission and scope requirements as the floor. See the bot
section of [routing floor v1](routing-floor.md). An untrusted proposal cannot assert them.

The result is a serializable value with table version, mandatory and selected agents,
depth and justification. It is separate from the existing strict `RoutingDecisionSchema`
and is not a stored decision. The seeded tests exercise changes, policies, proposals and
bot modes through the public API in the normal review package test suite.

This pure helper requires a trusted caller to provide prevalidated and size-limited input,
including the proposal, eligibility list and floor facts. It does not impose resource
ceilings or establish the provenance of those facts. The current worker executes a fixed
mock reviewer and does not consume this operation. Trusted admission, live provider
invocation, per-run durable recording and review presentation remain open;
[#352](https://github.com/CompleteTech-Review/completetech-review-engine/issues/352)
tracks the full record. The original source import remains open under
[#236](https://github.com/CompleteTech-Review/completetech-review-engine/issues/236).

`PassiveRoutingRecordSchema` and `recordRoutingDecision` provide a separate passive
snapshot contract, distinct from `RoutingDecisionSchema`. The schema rejects missing
mandatory selections, duplicates, tiers for unselected agents, and fusion groups that
fail isolation, contain unselected agents, or overlap. Fusion isolation is checked
against the complete supplied mandatory list. Optional metadata remains absent unless
supplied. A missing proposal retains its null justification. Metadata cannot override
the computed decision. Schema parsing and the typed helper enforce the same invariants.

This snapshot requires trusted, bounded inputs and complete mandatory policy facts. It
leaves authorization, durable storage, presentation and model invocation to the caller.
