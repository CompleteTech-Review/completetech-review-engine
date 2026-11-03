# Image verification

Pushes to `main` (and manual `workflow_dispatch` runs) sign each pushed image with
GitHub's official [`actions/attest-build-provenance`](https://github.com/actions/attest-build-provenance)
action, in addition to the BuildKit-generated SBOM and provenance (see
[container-images.md](container-images.md)). The attestation is a Sigstore-style,
keyless signature: the workflow's OIDC identity token is exchanged for a short-lived
certificate bound to this repository and workflow, so an image can be proven to come
from this repo's `images.yml` — not from a laptop or a fork. Attestations are stored
in the repository's artifact-attestation store and attached to the image in GHCR.

## Verifying with `gh attestation verify`

The `gh` CLI form (labelled: GitHub artifact attestations, OCI images):

```bash
gh attestation verify \
  oci://ghcr.io/completetech-review/ctr-api@sha256:<digest> \
  --repo CompleteTech-Review/completetech-review
```

- Use the digest, not the `main` tag (see [container-images.md](container-images.md)
  for where the per-image `digest-<image>` artifact and job summary live). The
  `ctr-worker` and `ctr-web` images verify the same way.
- `--repo` pins verification to attestations produced by this repository; anything
  signed elsewhere fails.
- Run it from a machine signed in to `gh` with access to the repo
  (`gh auth login`); attestations of a private repository need that read access.

A successful run prints the attestation with its certificate identity. Check that
the certificate's `openssl` subject alternative name resolves to the repository's
OIDC issuer and that the predicate type is `https://slsa.dev/provenance/v1`; the
attestation binds the image digest to this repository's publish workflow
invocation — the triggering branch ref (e.g. `refs/heads/main` on a push, a tag
ref when release tagging runs) and the commit SHA the image was built from —
along with the build parameters.
