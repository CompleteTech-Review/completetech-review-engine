# Offline public export delta

`diffPublicExports` compares caller-normalized inventories for two snapshots. Each
inventory lists every public entry point by package name and exact entry-point
subpath, including empty entry points. Each export has its public name (including
`default`) and either the `type` or `value` namespace; supply both records when
both are available. Aliases use the exported name, not the declaration's local
name or path. A moved internal declaration therefore does not create a delta.
Entries and names are case-sensitive. The input does not describe signatures,
behavior, module resolution conditions, or declaration identity.

An absent entry point means it is absent from that complete inventory. A removed
namespace is `removed-export`, except a removed value with a remaining type of the
same public name is `lost-value`. Added namespaces are returned separately. These
are observations, not a compatibility verdict or a release version recommendation.
An entry with an unresolved star must set `unresolvedStar`: an `unresolved-star`
diagnostic marks that side, and removals or additions which depend on its missing
names are suppressed. Stars do not forward `default`, so changes to `default` in
either namespace are still reported. Known exports still match normally. An incomplete inventory
cannot be represented by omitting entry points; do not compare one as complete.

Each snapshot permits at most 1,000 unique entry points and 10,000 total export
records; duplicate entries or duplicate name/namespace pairs, sparse arrays,
malformed names and oversized inputs are rejected with a generic error. Package
names and entry points use a bounded, conservative ASCII subset; export names use
bounded ASCII identifier syntax. A normalizer must reject or separately handle
unsupported names rather than silently omit them. Output ordering is deterministic,
extra input fields are discarded, and inputs are not mutated. Diagnostics carry
`static_tool` and the result has the component version; this is a ceiling for the
offline observation, not proof of execution or a test/runtime evidence claim.

Provenance is not accepted from the report or copied into the result. A trusted
caller must authorize the operation, authenticate extraction and bind the two
inventories to the correct package set and revisions. This component does not
parse TypeScript, resolve star exports, inspect files, execute tools or verify that
inventories are complete. The existing ReleaseGuard manifest already names an
export-surface diff and the existing review contract caps Tier 0 evidence at
`static_tool`; neither establishes that this component ran. This internal module is
not wired to shared exports, the sandbox, manifest, CI ingestion or the UI. Owners
must supply trusted extraction, pinned sandbox execution and integration, and decide
any release policy. Other baseline tools and live verification remain open.
