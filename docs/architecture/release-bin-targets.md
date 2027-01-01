# Offline release CLI command target check

`checkReleaseBinTargets` compares the named command entries of one package's
base and head bin maps with each snapshot's packed-file inventory. The input is
an already normalized list of `{ name, targetPath }` entries, rather than a
manifest parser. Command names are the identities: they are case-sensitive and
remain distinct from package export subpaths. Multiple names may point to the
same packed file.

Targets and packed files use the relative path conventions of
`checkReleaseEntryPointTargets`: an optional leading `./` is removed, and the
remaining bounded path must contain only safe ASCII segments. Paths are
case-sensitive. The two snapshots must name the same valid package and each
allows at most 1,000 commands and 10,000 packed files. Duplicate command names,
duplicate normalized packed paths, sparse arrays, malformed identities, unsafe
paths, and oversized inputs are rejected with a generic error.

## Findings and evidence

Diagnostics carry `evidenceLevel: 'static_tool'` and the result carries a
validator version. With complete base and head inventories:

- `removed-command` identifies a command name present in base and absent from
  head.
- `missing-target` identifies a retained or added head command whose target is
  absent from the head packed-file inventory.

Findings sort deterministically by code, command name, and side. If either
inventory is incomplete, the result is inconclusive and only the incomplete
inventory diagnostic is emitted; command removal and target absence cannot be
established from partial lists.

This helper does not read or unpack files, parse `package.json`, execute package
scripts or binaries, infer executable permissions, or establish that an
inventory is complete or bound to an authentic package revision. It supplies
static evidence only. It does not change package exports, manifests, runtime
activation, shared evidence exports, CI ingestion, or release policy. A trusted
caller must provide and authenticate the base and head inventories; wiring and
live package validation remain open.
