# Draft history requirement key continuity

`reviseDraftFromAnswer` verifies the retained requirement identity map against every
sealed document in `previous.versions` before allocating new requirement keys or
returning an exact answer replay.

During the existing history verification loop, each version's already-parsed
`ParsedPlannerPreview` contributes its requirement keys to the set of historical
keys, and the already-parsed latest document is reused directly on exact replay.
Before evaluating a replay or calling `assembleDraftRegister`, the helper checks
`previous.identities` and rejects:

- non-array identity collections or malformed identity entries,
- blank or non-string prior IDs and malformed requirement keys outside
  `REQ-01`..`REQ-999`,
- duplicate prior IDs or duplicate requirement keys (including on the exact replay
  path), and
- any omission of a requirement key present in any retained historical draft
  (`incomplete prior identity history`), including retired keys whose omission would
  otherwise let a new requirement recycle the highest historical number.

Legitimate retired entries—whether removed in a later retained draft or reserved from
earlier history—are preserved intact so restored requirements reclaim their original
key and newly introduced statements allocate strictly above every retained key. The
helper never guesses or reconstructs missing identities from similar requirement
prose, and it does not alter the `ctr.planner.preview/v1` format, earlier canonical
JSON bytes, SHA-256 seals, or historical task requirement references.

## Offline boundary

`reviseDraftFromAnswer` remains an offline, in-memory pure primitive. Durable storage
of draft histories and identity maps, transaction serialization, live GitHub command
authorization, interview regeneration, and approval binding remain outside this helper
and depend on the integration layer and the open owner decisions tracked in issues
842 and 843.
