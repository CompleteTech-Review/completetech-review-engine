# Offline label addition proposals

`planLabelAdditions` is the label-specific offline step after the generic
`planObjectDiff`. It accepts caller-approved label entries in their approved
order and a complete inventory bound to the same repository. Missing labels are
returned as `create`, matching key and digest identities as `reused` with their
observed IDs, and an existing label with a different digest as `review` with
both digests and its observed ID. A review proposal never appears as a create.

The generic diff rejects incomplete or differently bound inventories, malformed
entries, duplicate keys, and duplicate observed IDs, including duplicates on
unrelated objects. Unapproved inventory labels and other repository objects are
left untouched. Reobserving a newly created label with the approved digest
produces `reused`, so the proposal converges without another creation.

This function does not execute commands, access GitHub, resolve conflicts,
authorize approval, or perform writes. The caller remains responsible for
establishing approval and obtaining a complete, current snapshot.
