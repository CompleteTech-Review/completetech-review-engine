# Pinned pool readback into independent dual replay

`dual-pinned-pool-replay.test.ts` exercises the offline handoff from
`validateTierReadback` to `runIndependentDualSmoke` with the checked-in
independent dual workflow fixture. A synthetic mapping store returns two exact
mapping revisions and pool revisions. Trusted synthetic inventory resolves every
pool member to a canonical model identity and provider fingerprint.

The test checks the store calls against the requested mapping IDs and versions,
then selects named model ID and version pairs from the detached readback. It
clears the original inventory and mutates the store fixture after readback to
show that the selected values came from the snapshot. The runner receives those
explicit selections and dispatches both turns concurrently. Deferred turn
results exercise both completion orders; the resulting consensus votes retain
the same predecessor, agent and vote attribution in either order.

Readback rejects the whole candidate pools before the runner can dispatch a
turn when a stored pool revision differs from its requested pin. It also
rejects unsafe later candidates even when the first member of each pool appears
independent: one later candidate aliases the opposite tier's canonical model,
and another shares the opposite tier's vendor fingerprint. The test asserts
that no turn callback ran in each rejection case.

This is offline fixture evidence only. It does not choose pool members, define a
fallback policy, change registry schemas, establish inventory trust or provider
approval, authorize tenant use, or call live models. Production activation and
dispatch still require trusted tenant-bound inputs and their own authorization
and revalidation boundaries. Live-provider and corpus acceptance remain open.
