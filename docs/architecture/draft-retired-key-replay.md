# Retired requirement keys across draft replay

This regression scenario exercises `assembleDraftRegister` and
`reviseDraftFromAnswer` through the real `parsePreviewText` parser. Each version
contains at most 48 active requirements, while its retained identity history
grows past 100 entries. The preview parser's 100 requirement limit applies to
one document; it does not cap the cumulative identity history held by the
offline revision helper.

Removed requirements keep their keys reserved. Returning to an earlier identity
restores its key and uses the new statement, source and status. New identities
continue above the highest reserved key, including the transition through
`REQ-100`. Tasks resolve against the current register: a reference to an identity
that is only retired cannot produce a valid preview. Replaying an older accepted
answer returns the current history unchanged, and retained version seals
reparse with their original sources, assumptions and open questions.

This is an in-memory regression test and architecture note. It adds no storage,
approval behavior or posting integration.
