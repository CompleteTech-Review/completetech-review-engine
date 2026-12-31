# Draft revision history ownership

`reviseDraftFromAnswer` returns independent `OwnedDraftVersion` objects on both the
new-revision path and the exact answer replay path. Callers may mutate their working
history records after a call without corrupting previously returned snapshots, and
may mutate returned records without affecting caller-held history.

Before accepting a replay or appending a new version, the helper clones each retained
entry, verifies sequential numbering, session binding, preview encoding and SHA-256
seal, and rejects any duplicate non-null `answerRef` in the supplied history with
`ambiguous answer reference`. This prevents an ambiguous history from silently
matching the first of two revisions carrying the same answer reference.

Preview canonical encoding, SHA-256 seals, requirement identity history and version
numbering are unchanged. The helper remains an in-memory primitive only: it does not
add persistence, implement approval binding, or change the version assignment policy.
Durable history storage, serialization, authorization and approval remain the
responsibility of the integration layer and the open owner decision tracked in issue 843.
