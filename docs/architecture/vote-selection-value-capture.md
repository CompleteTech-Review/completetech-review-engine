# Vote selection value capture

`validateIndependentVotes` and `validateIndependentPools` validate trusted
registry selections without resolving aliases or connecting to providers. Each
validator captures the primitive `tier`, `modelIdentity`, and
`providerFingerprint` values for every vote or pool member once. It also
captures both tier names for each required vendor pair once. Format checks,
identity comparisons, provider comparisons, and pair lookups all use those
captured values, so caller supplied accessors cannot change a value between
validation and comparison.

Repeated aliases of one model inside a single pool remain valid because those
members are alternatives in one tier. A canonical model identity shared across
different voting tiers remains invalid. Required vendor pairs compare every
provider represented in both pools, including fallback members, while unrelated
tiers are not compared unless a pair names them.

The validators retain their existing input bounds and `TypeError` contracts.
They do not authorize tier mappings, infer canonical model identities, or
activate providers; registry boundaries remain responsible for supplying
trusted selections.
