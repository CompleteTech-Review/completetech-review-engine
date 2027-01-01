# Tier diagnostic evidence binding

`diagnosePinnedTierCapabilities` captures readback tiers and members, requirements,
vendor pairs, and alias map entries into owned data before validation. Both the
authoritative validator and gap reporting consume that same snapshot, so a caller
changing a map lookup or another input after capture cannot create a disagreement.
Map keys and readback member order are retained. Unexpected fields in captured
records fail closed, as do malformed records, with the stable
`validation-failed` result and no exception text.

Gap reporting remains per pinned primary and fallback. Repeated capability
requirements produce one gap per capability, while identity, vendor independence,
and other validator failures can still return a validation failure with no gaps.
The function does not alter activation, tier persistence, or public error
vocabulary.
