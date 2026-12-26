# Changesets

This repository uses [Changesets](https://github.com/changesets/changesets) to
version the apps and packages and to generate release notes.

## Add a changeset to a pull request

```bash
pnpm changeset
```

Select the packages whose public behaviour changed, choose `patch`, `minor` or
`major`, and write one or two sentences describing the change for the changelog.
Commit the generated `.changeset/*.md` file with the pull request.

A pull request that does not change a versioned package (docs, CI, planning) does
not need a changeset.

## Release flow

After a changeset merges to `main`, the **Changesets** workflow uses the release
bot to open or update a **chore: version packages** pull request with the version
bumps and changelogs. Review and merge that pull request. The workflow tags the
merged package versions.

Use the **Release notes** workflow for a manual, read-only preview. See the release
guide for [manual fallback and tag recovery](../docs/releases.md#manual-fallback-and-tag-recovery).

## Commands

```bash
pnpm changeset           # create a changeset interactively
pnpm changeset status    # list pending changesets and the versions they imply
pnpm version-packages    # apply pending changesets and write changelogs
python3 scripts/reconcile_release_tags.py  # push missing version tags from main
```

The configuration lives in [`.changeset/config.json`](config.json). Private packages
are versioned and tagged (`privatePackages.version` and `.tag`) because the
deployable apps are private, but no package is published.

## Changelog format

The built-in Changesets changelog generator writes entries grouped by bump type:

```markdown
## 0.1.0

### Minor Changes

- Add the review workflow skeleton and the local development stack.
```

Release notes are generated per package and per version; a root changelog is not
maintained separately.
