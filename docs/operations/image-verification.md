# Image verification

An explicitly authorized manual `workflow_dispatch` on protected `main`, with the
boolean `publish` input enabled, signs each pushed image with
GitHub's official [`actions/attest-build-provenance`](https://github.com/actions/attest-build-provenance)
action, in addition to the BuildKit-generated SBOM and provenance (see
[container-images.md](container-images.md)). The input defaults to `false`. Pull
requests, pushes to `main`, and default manual runs build without pushing and produce
no attestation. The attestation is a Sigstore-style, keyless
signature: the workflow's OIDC identity token is exchanged for a short-lived certificate
bound to this repository and its `images.yml` workflow, so an image can be proven to come
from this repo's publish workflow, not from a laptop or a fork. Attestations are stored in
the repository's artifact-attestation store and attached to the image in GHCR.

## Automatic check in the publish job

The publish job runs `scripts/verify-image-attestation.sh` after the attestation is written
and before the digest is recorded. The job fails unless `gh attestation verify` accepts the
attestation with all of these pinned values:

| Check            | Expected value                                                                    |
| ---------------- | --------------------------------------------------------------------------------- |
| Image and digest | `oci://ghcr.io/completetech-review/<image>@<digest pushed by this job>`           |
| Repository       | `CompleteTech-Review/completetech-review-engine` (`--repo`)                       |
| Signer workflow  | `CompleteTech-Review/completetech-review-engine/.github/workflows/images.yml`     |
| Source ref       | the run's `github.ref`, restricted to protected `refs/heads/main` by the workflow |
| Source commit    | the run's `github.sha`, the commit the image was built from                       |
| OIDC issuer      | `https://token.actions.githubusercontent.com`                                     |
| Predicate type   | `https://slsa.dev/provenance/v1`                                                  |

The workflow permits new publication only from protected `main`; other branches and
tags cannot enter its publish job. The verification helper still accepts a caller-supplied
source ref so historical builds can be verified against their actual source. That ref
must start with `refs/heads/` or `refs/tags/`, and the rest must
be a valid name under Git's own rules, as checked by `git check-ref-format`. Names with `+`,
`@`, `%`, `#` and non-ASCII characters are valid names. So are some shell metacharacters,
such as `$`, `;`, `&`, `|`, quotes and backticks. Such a name is passed to `gh` as one
quoted argument and is never evaluated. Names that Git rejects fail the publish after the
images have already been pushed. These include `..`, `~`, `^`, `:`, `*`, `?`, `[`, a
backslash, a space, a trailing `/`, a `.lock` component, `@{`, and any control character. Their tags remain in
GHCR without a verified attestation.

The publish job also requires `gh` 2.102.0 or later and fails before verifying if the
installed `gh` is older or its version cannot be read.

## Verifying by hand

To verify a published image yourself, pass the same values. Use the digest from the
`digest-<image>` artifact or the job summary (see [container-images.md](container-images.md)):

```bash
gh attestation verify \
  oci://ghcr.io/completetech-review/ctr-api@sha256:<digest> \
  --repo CompleteTech-Review/completetech-review-engine \
  --signer-workflow CompleteTech-Review/completetech-review-engine/.github/workflows/images.yml \
  --source-ref refs/heads/main \
  --source-digest <40-character commit SHA> \
  --cert-oidc-issuer https://token.actions.githubusercontent.com \
  --predicate-type https://slsa.dev/provenance/v1
```

- Use gh 2.102.0 or later (`gh --version`). Earlier releases match `--signer-workflow`
  by prefix only, so they would accept a signer whose path merely starts with
  `images.yml`. Upgrade gh before relying on the check.
- Use the digest, not the `main` tag. The `main` tag moves with each main build. The
  `ctr-worker` and `ctr-web` images verify the same way.
- `--repo` limits lookup to attestations for this repository. `--signer-workflow`,
  `--source-ref` and `--source-digest` then fail verification for an attestation that was
  signed by another workflow, built from another ref, or built from another commit.
- Registry access: `gh attestation verify oci://…` authenticates to GHCR with your local
  `gh` token, so the token needs the `read:packages` scope. Add it with
  `gh auth refresh -s read:packages` if verification fails at registry authentication.
  The publish job does not use this token; it uses the workflow's `GITHUB_TOKEN` with
  `packages: write`.
- Attestations of a private repository also need repository read access (`gh auth login`).

## What the certificate binds

The signing certificate records the identity of the workflow run that produced the
attestation. The fields that matter here are:

- the **Subject Alternative Name (SAN)**: a URI of the form
  `https://github.com/<owner>/<repo>/.github/workflows/images.yml@<ref>`. This is the
  workflow identity, and it is what `--signer-workflow` checks against the workflow path.
- the **OIDC issuer**: stored in the certificate's issuer extension, OID
  `1.3.6.1.4.1.57264.1.8` (Issuer V2). The older `1.3.6.1.4.1.57264.1.1` is deprecated.
  For GitHub Actions the issuer is `https://token.actions.githubusercontent.com`. The issuer
  is not the SAN, and it is not a value that the SAN resolves to.

A successful run prints the verified attestation. The predicate type must be
`https://slsa.dev/provenance/v1`. The statement's subject digest is the pushed image digest,
and the certificate's source ref and source commit are the values listed in the table above.
