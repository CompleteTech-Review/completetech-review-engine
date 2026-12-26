# Releases and versioning

<!-- ctr-key: CTR-E02-F06-T01 -->

Every app and package is versioned independently with
[Changesets](https://github.com/changesets/changesets). A change that alters a
package's behaviour includes a changeset. The Changesets workflow opens a version
pull request with the version bumps and changelogs for the affected packages.

## Pull requests

```bash
pnpm changeset
```

Pick the changed packages and the semver bump, write a user-facing sentence, and
commit the generated `.changeset/*.md` file. Docs, CI and planning-only changes do not
need a changeset.

## Version pull request

After a changeset merges to `main`, the **Changesets** workflow uses a dedicated
bot identity to open or update a **chore: version packages** pull request. It runs
`pnpm version-packages`, which consumes the pending changesets, bumps package
versions and updates their changelogs. Review and merge the pull request under the
normal protection rules. Once no changesets remain on `main`, the workflow runs
`pnpm release` and pushes the resulting package tags. If another changeset arrives
before the version PR merges, tagging waits until the pending changesets are consumed.
The packages are private and are not published to npm.

A repository owner must provision a dedicated bot fine-grained PAT or GitHub App
installation token with repository contents:write and pull-requests:write, and store
it as the Actions secret `RELEASE_BOT_TOKEN`. A GitHub App installation token expires,
so the owner must arrange its renewal in the secret if using that option. The bot
must be allowed to create and update pull requests and push the Changesets branch and
tags under the repository rules. Never commit the token. A missing or expired secret
makes the workflow fail; restore it and rerun the main-branch workflow. The bot token
is used for the PR so its pull_request event can start the required CI, CodeQL,
Workflow lint and Database migrations checks. The owner must verify those checks and
the resulting tags in GitHub after provisioning the identity.

The **Release notes** workflow remains a manual, read-only preview: it runs the
version step, writes changelogs to the job summary and uploads `release-notes.md`.
If automation is unavailable, a release manager can run `pnpm version-packages` on a
branch, open a version PR, and run `pnpm release` and push the tags after merge.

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
