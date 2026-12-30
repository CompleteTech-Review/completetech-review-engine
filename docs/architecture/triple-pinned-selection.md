# Pinned pool readback into triple consensus smoke

`triple-pinned-selection.test.ts` composes `validateTierReadback` with
`runTripleConsensusSmoke` and the checked-in triple consensus workflow fixture.
The fixture store returns three versioned mappings, each with multiple members.
Synthetic trusted inventory resolves every exact model ID and version to a
canonical model identity and provider fingerprint. All three tier pairs are
required to pass independence validation.

The positive case explicitly selects the named secondary member in each
readback pool and runs all three turns. It checks the selected identities,
mapping and pool pins, and the resulting votes. Negative cases place a provider
collision in an unselected member, map two member IDs to one canonical model,
or give unselected members a cross-tier provider collision. Each fails during
readback before any turn callback runs. Another case changes a selected
identity on the runner's final selection check and confirms that the smoke
rejects after the three calls, before the votes can produce a reusable result.
Reversing inventory insertion order leaves the readback snapshot and smoke
result unchanged.

This is offline synthetic evidence for the composition of these validators and
the smoke runner. It does not choose vendor routes, authorize provider use,
activate a preset, or define missing-vote policy. Trusted inventory authority,
vendor approvals and live corpus acceptance remain open for their owners.
