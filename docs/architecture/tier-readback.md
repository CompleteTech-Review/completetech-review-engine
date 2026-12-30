# Offline tier mapping readback

`validateTierReadback` composes the existing `getTierMapping` read contract with
offline validation for a caller-selected set of voting tiers. The caller supplies
one trusted tenant, explicit mapping IDs and versions, the expected tier key and
pool ID/version for every mapping, an inventory keyed with
`tierInventoryKey(modelId, modelVersion)`, and the required independent vendor
pairs. The store is injected and receives only the tenant and explicit mapping
reference for each read.

Each returned mapping must match every supplied pin and contain between one and
128 members. Duplicate tier labels, repeated mapping references, repeated exact
model references, unresolved inventory entries and malformed trusted identities or
fingerprints are rejected. Member order is preserved. Validation uses canonical
model identities and provider fingerprints for every member in every requested
tier, including members later in a pool, through `validateIndependentPools`.

The frozen result is a detached snapshot containing the tenant, tier labels,
mapping ID/version, pool ID/version and ordered resolved member identities and
fingerprints. It records the exact versions read; it does not resolve scope or
precedence, approve models, select a member, activate routing or make a live
authorization decision. Callers must source the tenant, pins, inventory and vendor
policy from trusted inputs. Store errors remain the store's responsibility and are
propagated to the caller.
