# Offline answer triggered draft revisions

`reviseDraftFromAnswer` is an internal pure helper for an already accepted parsed
`/answer` command. The answer reference and history must belong to the same session,
and a new revision must name the exact current version as its predecessor. The caller
supplies the revised statements, identities, tasks, assumptions and open questions;
the helper does not generate content or write storage.

The helper passes the complete prior identity history to `assembleDraftRegister`,
including identities whose requirements were removed. Reintroduced identities retain
their old keys, while newly seen identities receive keys above every reserved key.
Task requirement identity references are translated to keys, and the complete preview
is validated through `parsePreviewText` before its canonical JSON and SHA-256 are
stored in a newly appended version. Earlier version seals remain in the returned
history unchanged.

An answer reference is consumed at most once. Replaying the same reference with the
same parsed answer and revision content returns the existing history; changing that
content under the same reference is rejected. A stale predecessor is rejected for a
new reference. The helper carries no approval field, so approval cannot transfer to
the appended version.

This is an offline planning primitive. Session acceptance, durable identity/version
history, transaction serialization, approval records and publication remain the
responsibility of the integration owner. It does not change runtime replies or
perform database writes, and it does not establish the open owner decision in issue
843 about immutable version assignment and approval binding in the live flow.
