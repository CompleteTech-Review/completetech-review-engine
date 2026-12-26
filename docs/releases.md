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
has its own release history. Engine package commands do not publish it. The owner
must decide licensing and publication and provide repository access and authorized
signer identity and verification material. Publishing and promotion are the
owner's responsibility. A reviewed release script is still missing and needs a
follow-up; this document does not provide a publishing procedure.

Before a release, the owner must verify that the exact commit was merged through
review and branch protection, its checks passed, and its checked-in `dist/` matches
the reviewed source. Compare the Action contract with the applicable verified
stable release: input names and defaults, output names and meanings, and workflow
permissions. For the initial release, the [accepted Action manifest](https://github.com/CompleteTech-Review/completetech-review-action/blob/022450e355b1c3f33ba0f56c5d283c0cc0f5b7a6/action.yml)
is the baseline; its defaults are `dry-run: 'true'`, `tools: 'none'`, and
`evidence-tiers: '0'`. Select a valid exact `v<semver>` version: patch for
compatible fixes, minor for compatible additions, and a new major for breaking
changes. Exact version tags must remain immutable.

The exact tag must be annotated and signed by an authorized release signer. After
publication, verify its signature against independently trusted signer material,
its authorization and its target commit, and verify the published release refers
to that exact tag with the correct stable or prerelease status. Check the intended
Latest release against the verified release history. Stop and investigate if any
required evidence or state is missing, ambiguous, or inconsistent.

Only the latest compatible stable `1.x` release may advance `v1`. Before promotion,
verify the current `v1` target and its release, compare the candidate contract with
that target, and establish that the candidate has higher semantic version
precedence. For initial promotion, use the applicable verified stable release
history or the accepted manifest when there is no prior stable release. Prereleases,
breaking changes and older releases must not move `v1`. After promotion, verify
that `v1` and the signed exact tag resolve to the reviewed commit. Workflows that
need reproducible runs can pin the verified full commit SHA.

Record the release URL, exact tag, status, signer verification and commit SHA in
the [release tracking issue](https://github.com/CompleteTech-Review/completetech-review-engine/issues/608).
For promotion, record the verified current target and, when independently
confirmed, the prior target and compatibility evidence. Initial creation is not a
movement between releases. Keep the issue open until evidence demonstrates a
signed release and a compatible `v1` movement between distinct verified stable
`1.x` release commits. No live release or promotion is demonstrated here; these
steps require the owner's decisions, repository access and an authorized signer.
