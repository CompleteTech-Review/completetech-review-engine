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

### Release evidence and promotion procedure

This procedure must be performed in a checkout of the companion repository by an
authorized release operator. The engine's release-notes workflow does not publish
the Action. Before starting, obtain the owner's authorized signer identity and
verification material through a trusted channel, and confirm the companion's
branch and tag protections allow the intended release. Stop if any check fails or
the signer cannot be authenticated.

1. Record the reviewed commit SHA and evidence of its passing checks and matching
   `dist/`. Review the changes against the current `v1` contract and select the
   exact semver according to the rules above. A prerelease is not a `v1` target.
2. Have the authorized signer create a signed annotated tag for that exact commit.
   Verify the tag with `git verify-tag <exact-tag>` using the independently trusted
   signer material; check that the signer is authorized, that
   `git cat-file -t refs/tags/<exact-tag>` reports `tag`, and that
   `git rev-parse refs/tags/<exact-tag>^{commit}` is the reviewed SHA. A successful
   cryptographic verification alone does not establish signer authorization.
3. Publish the exact tag without overwriting any existing tag and create the
   GitHub release tied to it. Fetch the published exact tag into a clean verification
   checkout, repeat signature and target verification, and record the release URL,
   tag, signer identity and verification result, and commit SHA in the tracking
   issue. If publication or verification fails, stop before moving `v1`.
4. For a compatible stable `1.x` release only, record the current remote `v1`
   target and confirm this version is newer than its current stable target. Move
   `v1` to the verified exact tag's commit using a lease against the observed old
   tag object; for the first release create it only if absent. If the lease fails
   or the remote state is uncertain, re-fetch and re-evaluate rather than forcing
   an update. Do not move `v1` for prereleases, breaking changes or older releases.
5. Fetch both published tags into a clean verification checkout. Confirm that
   `v1` and the signed exact tag peel to the same reviewed commit, verify the exact
   tag signature again, and record the old and new `v1` targets and results in the
   tracking issue. If verification fails, stop and investigate; an authorized
   operator must assess any rollback against the then-current remote tag before
   changing it. Never rewrite the exact release tag.

The procedure describes the evidence required; it does not demonstrate that a
release was signed or that `v1` moved. Those live steps require access to the
companion repository, an authorized signer and the owner's publication decision.
