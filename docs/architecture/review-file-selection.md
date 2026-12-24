# Resolved-attribute review file selection

<!-- ctr-key: CTR-E07-F04-T04; bounded child #1237 of #349 -->

`selectReviewFiles` prepares optional content selection from resolved Git attributes.
It is a pure component, not a Git client, attribute evaluator, authenticated snapshot,
routing runtime or completed review. The worker's [admitted file analysis](admitted-file-analysis.md)
binds this selection to Git metadata, a retained score and a required review plan.

This is a new `ctr-review-files-v1` replacement derivation under the
[replacement contract](../spec/replacement-contract-v1.md), not a reconstruction
of missing Product Spec §7/§8. It does not change `ctr-areas-v1`, its persisted
classifications, existing policy behavior or the separate #350 floor table.

## Input and decoding

The input identifies `baseSha`, `headSha` and `attributeBaseSha`, the changed
`files` with optional `previousPath`, effective `mandatoryAgents`, existing
`floorAgents`, and complete `attributeOutput`. Both SHA fields describing the
base must agree. This detects inconsistent supplied provenance; it does not
authenticate caller claims or prove that Git evaluated that tree.

Attribute output must contain exactly one NUL-delimited
`path / attribute / value` triple for each of `linguist-generated` and
`linguist-vendored` on every distinct current and previous path. The final NUL is
required. An empty path set requires empty output. Order does not matter; unknown
paths/attributes, duplicate or missing triples and unsupported values reject the
entire operation with `ReviewFileSelectionError` and a fixed diagnostic. No
partial exclusions escape an error.

| Resolved token                  | Optional selection                       |
| ------------------------------- | ---------------------------------------- |
| `set`, `true`                   | Mark the path with that exclusion reason |
| `unset`, `unspecified`, `false` | Do not exclude for that attribute        |
| Any other value                 | Reject the complete input                |

The format follows [git-check-attr](https://git-scm.com/docs/git-check-attr).
Git documents a lossy case: literal `=unspecified` prints the same token as an
unspecified attribute; literal `=unset` likewise collides with the false-state
token. This component conservatively retains those paths for optional review.
It does not claim full equivalence with Linguist's arbitrary string values or
automatic generated/vendor heuristics. Unmarked `vendor/`, `dist/` and minified
filenames remain eligible. See the upstream
[Linguist overrides](https://github.com/github-linguist/linguist/blob/main/docs/overrides.md)
and [Git attributes](https://git-scm.com/docs/gitattributes) for producer semantics.

Inputs are bounded to 300 changed file records, 4096 UTF-8 bytes per path, 5 MiB
of resolved output and 64 keys in each required-agent input. Paths must already
be canonical repository-relative names: no empty/dot/parent segments, backslashes,
control characters or lone surrogates. Literal spaces, glob characters and valid
Unicode are data, not patterns or command arguments. Duplicate current paths are
rejected; overlapping current/previous paths are deduplicated. Validation is not
a hostile-JavaScript sandbox or a substitute for producer-side read/allocation caps.

## Required work and lockfiles

The immutable result has four distinct selection outputs:

- `routingPaths`: every current and previous path, sorted and deduplicated. Use
  this complete set for area/risk classification, mandatory conditions, docs-only
  decisions and all required-agent content. It is never filtered by attributes.
- `optionalPaths` and `excludedFiles`: optional content and explicit exclusion
  reasons. Empty optional content does not authorize a passing or completed review.
- `lockfilePaths`: protected dependency snapshots identified by the rule below.
- `requiredAgents`: the sorted union of every supplied mandatory/floor key plus
  `supply-shield` whenever `lockfilePaths` is nonempty. Unknown valid agent keys
  are preserved; this component does not resolve or execute their manifests.

Lockfile recognition is case-insensitive on the complete basename. The explicit
list is `bun.lock`, `bun.lockb`, `cargo.lock`, `composer.lock`, `gemfile.lock`,
`go.sum`, `gradle.lockfile`, `npm-shrinkwrap.json`, `package-lock.json`,
`packages.lock.json`, `package.resolved`, `pipfile.lock`, `pnpm-lock.yaml`,
`poetry.lock`, `uv.lock` and `yarn.lock`. Any basename ending in `.lock`, `.lockb`
or `.lockfile` also receives the floor. This conservative suffix rule can select
extra work; it protects unfamiliar lockfile families without claiming a universal
ecosystem catalog. `go.sum` is deliberately protected dependency metadata, not a
claim that it is literally a lockfile. Other unrecognized names remain in
`routingPaths`, but receive no new floor from this component.

Generated/vendored flags never remove that floor or required context. Renames away
from lockfile names still select SupplyShield via `previousPath`; deleted files
must remain in the producer's changed file list. Consumers must retrieve the
appropriate pinned base/head content or diff for each path, including deletions
and previous names. Returning a key or path is not evidence that this work ran.

## Producer and consumer obligations

A future trusted producer must obtain every applicable committed `.gitattributes`
file from the immutable base, resolve Git precedence/macros/quoting using a supported
resolver, and disable ambient system/global/info attributes. Proposed PR attributes
cannot control current review exclusion. Bind complete output and changed files to
the admitted tenant/repository/base/head and retain hash/version provenance for
replay. Acquisition failure, truncation, invalid metadata or cancellation must
prevent a successful routing decision. SHA-shaped strings alone are insufficient.

The consumer must compute conditions and inherited requirements from the full
`routingPaths`, union the returned `requiredAgents` with later mandatory decisions,
and preserve full required context through execution. Never run docs-only skipping
or mandatory-condition evaluation on `optionalPaths`. Neither side of this
integration exists in this component. Activation remains parent work.

## Verification and rollback

The focused test file exercises all supported attribute-state combinations,
lockfile overrides, renamed/previous paths, required-key preservation, complete
decoding, bounds and frozen ownership. One owned disposable Git fixture resolves
staged attributes with nested overrides, a macro, quoted names and lossy value
tokens; a changed working-tree attribute file cannot replace the indexed fixture.
This is synthetic local evidence, not repository acquisition or live GitHub proof.

Run the focused suite with `pnpm --filter @ctr/core exec vitest run test/review-file-selection.test.ts`.
Normal `pnpm verify`, fresh final-head independent reviews and required CI still
apply before integration. Rollback removes the new module/export; no database,
policy activation or existing classifier behavior is changed.
