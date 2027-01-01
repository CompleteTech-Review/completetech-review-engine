# Offline Go import replacement drift

`detectGoImportReplacementDrift` compares two caller-normalized Go import edge inventories. It reports retained edges whose explicit replacement identity changes, including adding a replacement, changing its module path or version, and removing it. An ordinary version update to the original module is not replacement drift.

## Input contract

Each inventory must assert `complete: true` and provide at most 10,000 edges. Every edge carries a build profile (`targetOS`, `architecture`, normalized build tags, and `production` or `includes-tests` scope), importing package, imported package path, original module path and version, and either a replacement module path and version or `null`. The caller supplies normalized records from each revision; this module does not execute `go list` or infer module resolution.

Edges match only when build profile, importing package, imported package path, and original module path match. This keeps package paths sharing a prefix, nested module paths, different importers, and test-only edges distinct. Original module version changes alone do not count as replacement changes. A missing edge on either side cannot establish a retained import and is not reported.

Incomplete inventories, malformed identities or profiles, duplicate edge keys, or oversized input produce an inconclusive result. Results are sorted by profile and edge identity, capped at 1,000 drift records, and carry the `static_tool` evidence ceiling. That ceiling describes the maximum evidence class; it does not claim that Go ran, validate upstream provenance, consult a module proxy, resolve local replacement paths, or establish that a drift is an architectural violation. The caller must normalize and authenticate the source inventories and account for Go replacement directives that resolve to local paths before supplying evidence.
