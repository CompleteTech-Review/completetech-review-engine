# Conditional specialist fusion

The replacement engineering contract permits a bounded eligibility check, not
activation or production authority. `evaluateSpecialistFusion` accepts projections
(`key`, `eligible`, `attribution`) from validated, versioned registry manifests,
a complete resolved mandatory-agent list, and a trusted resolved risk class. The
caller is responsible for those sources and for binding them to the same change.
The existing risk scorer returns a score, not a low-risk classification; this
function does not choose a threshold or turn an unknown score into low risk.

Only the explicit `low` class permits a group of two to thirty known specialists
whose manifests each declare eligibility and per-agent attribution. The existing
fusion isolation guard checks canonical, unique identities, the complete mandatory
list and the dedicated DataGuard, ThreatSentinel and TrustKeeper exclusions.
ShipReady is deterministic policy and cannot join a model fusion group. Malformed,
missing, ambiguous or non-low inputs deny fusion. Success returns detached,
immutable per-agent attribution slots, not findings or proof that a runtime has
preserved attribution. Runtime selection, execution, result attribution and policy
integration remain separate work; denial does not remove required review.
