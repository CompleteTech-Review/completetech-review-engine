# Release CLI bin name collisions

`compareReleaseBinNameCollisions` compares normalized before and after npm `bin`
mappings across explicit consumer installation sets. Within each consumer, it
groups exported commands by exact command name, keeping each package's identity
(including scope) and normalized relative target path.

The check separates three outcomes:

- **New collisions** (`newCollisions`): commands with two or more providers in
  `after` where at least one provider was not providing that command in `before`.
- **Persisting collisions** (`persistingCollisions`): commands with two or more
  providers in `after` and no newly added provider compared with `before`.
- **Target changes** (`targetChanges`): commands provided by the same single
  package before and after whose declared target path changed.

It never assumes that all workspace packages or unrelated consumer groups are
installed together. Incomplete snapshot inventories mark the comparison
`inconclusive` and suppress all findings. Incomplete consumer membership or an
incomplete package inventory for a consumer member marks the result
`inconclusive` and suppresses findings for that consumer only. Inputs are size
bounded, duplicate packages, commands, consumers, and member entries are
rejected, and all outputs are deterministically ordered with evidence level
`static_tool`.

This check is internal to `@ctr/evidence`. It operates only on supplied static
data; it does not read `package.json`, invoke package managers, or infer which
executable wins on `PATH` or in `node_modules/.bin`. The caller must supply
accurate normalized inventories and explicit consumer group membership. It has
no runtime wiring or external tool access.
