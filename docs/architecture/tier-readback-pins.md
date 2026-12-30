# Tier readback request pinning

`validateTierReadback` captures a detached snapshot of its caller-supplied
request before invoking the first asynchronous store read.

## Capture timing

Before the first `await getTierMapping(...)` call, the validator validates the
top-level input shape and copies:

- `tenant`
- `store.getTierMapping` (invoked with `store` as `this`)
- `mappings`, copying each entry's `id`, `version`, `tier`, `poolId` and
  `poolVersion` once after validation
- `inventory`, copying every entry from the `Map` and cloning each object's
  `modelIdentity` and `providerFingerprint` fields
- `vendorPairs`, copying each array entry and cloning each object's `first` and
  `second` fields

After capture, the original `input` object, nested mapping references,
`inventory` map and model records, and `vendorPairs` array and pair objects are
not consulted again. Subsequent store lookups, pin comparisons, inventory
resolution, cross-tier independence checks and the returned frozen snapshot all
use only the captured values.

## Error semantics and scope

Validation timing and error messages are unchanged: malformed mapping
references still fail before the first read, invalid `vendorPairs` still fail
in `validateIndependentPools`, unreferenced inventory entries are not rejected
eagerly, and errors thrown or rejected by the store propagate directly to the
caller. This function remains an offline validator; it does not resolve
activation, precedence or live authorization rules.
