# Releases and versioning

<!-- ctr-key: CTR-E02-F06-T01 -->

Every app and package is versioned independently with
[Changesets](https://github.com/changesets/changesets). A change that alters a
package's behaviour includes a changeset. A release manager applies pending changesets
and opens a version pull request with the version bumps and changelogs for the
affected packages.

## Pull requests

```bash
pnpm changeset
```

Pick the changed packages and the semver bump, write a user-facing sentence, and
commit the generated `.changeset/*.md` file. Docs, CI and planning-only changes do not
need a changeset.

## Version pull request

After a changeset merges to `main`, a release manager runs `pnpm version-packages` on
a branch. The command consumes the pending changesets, bumps each changed package's
`version`, writes a `CHANGELOG.md` entry per package, and removes the consumed
changeset files. Commit those changes and open a **chore: version packages** pull
request. Review the bumps and notes like any other pull request. After merge, tag the
versions with `pnpm release`. The packages are private, so nothing is published to
the public npm registry.

The **Release notes** workflow (manual `workflow_dispatch`) runs the same version
step in a read-only job, writes the changelogs to the job summary, and uploads
`release-notes.md`. It cannot open the version pull request itself, because a pull
request created with `GITHUB_TOKEN` does not trigger the required checks; automating
that step needs a dedicated bot identity (follow-up).

`pnpm release` was verified on a throwaway version bump: it created the five
`@ctr/*@0.1.0` git tags and did not publish the private packages to npm.

## Versioning rules

- `patch` for compatible fixes that change behaviour.
- `minor` for new capabilities.
- `major` for breaking API or configuration changes.
- Internal dependency bumps use `patch` (`updateInternalDependencies`).
- Apps are private but versioned and tagged, so a deployable can be identified by
  version and commit.

## Commands

```bash
pnpm changeset           # create a changeset
pnpm changeset status    # show pending changesets and implied versions
pnpm version-packages    # apply pending changesets and write changelogs
pnpm release             # tag the merged package versions
```

The configuration is [`.changeset/config.json`](../.changeset/config.json); the
writer's guide is [`.changeset/README.md`](../.changeset/README.md).

## Companion GitHub Action

For dry-run examples across five ecosystems, see the [Action guide](action/README.md).

The [companion Action](https://github.com/CompleteTech-Review/completetech-review-action)
has its own release history. The engine's package-version commands cover the packages
in this repository. The owner decides licensing and publication at the first tagged
Action release. The companion repository remains private until that decision.

Base each Action release on the exact commit merged through the companion
repository's review and branch protection. Confirm that the checks for that commit
passed and the checked-in `dist/` matches the reviewed source. Compare changes to
the current `v1` contract before promoting a release. For the first release, use
the [accepted Action manifest](https://github.com/CompleteTech-Review/completetech-review-action/blob/022450e355b1c3f33ba0f56c5d283c0cc0f5b7a6/action.yml)
as the baseline. Its defaults are `dry-run: 'true'`, `tools: 'none'`, and
`evidence-tiers: '0'`. Check input names and defaults, output names and meanings,
and workflow permissions when evaluating compatibility.

- Give every release an exact semantic version tag, such as `v1.2.3`. Use a patch
  for compatible fixes, a minor version for compatible additions, and a new major
  version for breaking changes. Keep exact version tags immutable.
- Require a signed annotated exact version tag from an authorized release signer.
  Verify the signature and confirm the tag resolves to the reviewed commit. Tie
  the release to that exact version tag.
- Advance `v1` to the latest compatible stable `1.x` release after verifying the
  signed exact tag and the release's compatibility.
  Prereleases and breaking releases leave `v1` at its current target. Workflows
  that require reproducible runs can pin the full commit SHA from the verified release.

Record the release URL, exact tag, signer verification and commit SHA in
[the release tracking issue](https://github.com/CompleteTech-Review/completetech-review-engine/issues/608).
For a `v1` promotion, record the old and new targets, then verify that the
published `v1` and the signed exact version tag resolve to the same commit.
The issue remains open until the signed release and compatible `v1` movement
are demonstrated.
