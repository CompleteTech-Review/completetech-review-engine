# Five tier mapping revision rollover

The local replay in `packages/model-registry/test/tier-five-role-rollover.test.ts`
keeps two complete synthetic mapping revisions available for `router`, `standard`,
`deep`, `verifier`, and `remediation`. Each revision is resolved through
`validateTierReadback` and then composed with `validatePinnedTierCapabilities`.
The fixture records each exact `(mapping id, mapping version)` request and gives
the router's `shared-model` distinct version 1 and version 2 identities and
provider fingerprints. Reading revision 2 does not prevent validating revision
1's complete roster afterward.

The fixture also changes pool versions while retaining `deep-fallback@1` as a
standard tier member. Historical inventory is keyed by exact model ID and
version, so removing `shared-model@1` makes the old mapping fail readback. A
version 2 alias that borrows version 1's identity, provider fingerprint, or
capability flags fails the capability composition checks. Adding the verifier
model as a deep fallback fails the deep/verifier independence check.

This is local versioning evidence for the existing offline validators. The
synthetic store deliberately retains both revisions and is not evidence of
persisted audit history, production registry approval, live provider metadata,
or any routing or activation decision. Registry maintainers still need to
provide the approved authoritative inventory and establish how historical
records are retained in the deployed store.
