# Tier alias and scoped readback parity

`packages/model-registry/test/tier-alias-readback-parity.test.ts` feeds paired,
trusted model fixtures through `validateAliasPoolMapping` and the scoped
`validateTierReadback`. Alias records and scoped model inventory entries carry
the same canonical identities and provider fingerprints. Scoped mapping pins use
distinct mapping, pool, model and version identifiers; the inherited organization
pin and agent-specific pin are both ownership checked before readback.

| Hand-labelled case                                                   | Alias validator | Scoped readback |
| -------------------------------------------------------------------- | --------------- | --------------- |
| A deep fallback has the verifier primary's canonical identity        | Reject          | Reject          |
| Deep and verifier fallbacks share one canonical identity             | Reject          | Reject          |
| A deep fallback shares the verifier vendor under a vendor constraint | Reject          | Reject          |
| The same vendor collision has no vendor constraint                   | Accept          | Accept          |
| Reordered members with independent identities and vendors            | Accept          | Accept          |

For accepted cases, the test compares sorted canonical membership by tier while
also checking that a separate agent group remains independent of the primary
agent's voting pool. The paired records retain distinct versioned store IDs even
when the canonical identity or provider fingerprint is deliberately changed.
All required capabilities remain true across both paths.

These are local synthetic checks of validator parity. They do not establish
registry provenance, an approval decision, policy precedence, activation,
persistence or live authorization behavior. Supplying current trusted inventories
and wiring the checks into an authorized activation boundary remain integration
work.
