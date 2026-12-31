# Pinned policy client replay proof

`apps/worker/test/pinned-policy-client-replay.test.ts` exercises the exported
`createBaseConfigClient` against a local GitHub API fetch double, then sends each
returned source through `resolveBasePolicy`. The fixture has distinct valid policy
blobs at two base commits and a pull request head policy that replaces the required
agent. After resolving the first commit, the simulated `main` branch advances. A
second request pinned to the first commit returns the same blob, base SHA, policy
provenance, and required routing agent; a request pinned to the second commit
returns its distinct blob and policy. The test also checks the exact commit refs
requested and verifies malformed blob data and a missing pinned file reject without
requesting the pull request head or mutable branch.

This is an offline client and resolver proof. It does not establish trusted
admission, tenant authorization, immutable persisted run binding, or production
policy enforcement. The existing restricted mock profile and policy schema remain
unchanged. The trusted caller and the owner decision about admission authority
remain open, as described in `repository-policy-yaml.md`.
