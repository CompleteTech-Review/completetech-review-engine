# Finish specialist binding

Opt-in finish evidence maps each direct predecessor node to a specialist identity.
When the mapped predecessor is a `specialist_agent`, its parsed `config.agent`
must equal the mapped identity before the finish output is derived. This binds the
trusted roster mapping to the pinned workflow node as well as to the identity in
the predecessor result. A conflicting assignment throws before a successful finish
record can be returned.

Mappings for other predecessor types retain the existing output identity and status
checks. The required roster remains caller supplied: an unmapped required member is
reported as missing, and an optional failed result is retained without making the
roster incomplete. This does not infer a roster or dispatch specialists.
