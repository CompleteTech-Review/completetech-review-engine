# CI finding links must not be blank

SupplyShield, TrustKeeper, ModelGuard and DocSmith project independently trusted
CI observations onto findings. Finding IDs and linked report IDs must contain at
least one non-whitespace character according to JavaScript's whitespace definition.
Their existing length limits still apply. IDs are opaque: validation does not trim,
change case or normalize them, and correlation uses exact string equality. A padded
ID therefore matches only the same padded ID. DocSmith continues to accept `null`
for unlinked evidence; a blank string is not an unlinked marker.

These projections already checked scope, accepted supported evidence types and
promoted matching outcomes under their existing rules. This change only closes the
blank-ID gap; it does not authenticate an ID or establish that a report reproduced
a finding. The caller must independently authorize scope, verify provenance and
outcome, and establish the exact link. TrustKeeper ignores evidence from other
scopes, while the other projections reject mixed scopes as before.

The checks and tests are offline. Integration owners must connect trusted evidence
and verify the actual customer CI path; these projections do not demonstrate live
service operation or complete the broader specialist acceptance criteria.
