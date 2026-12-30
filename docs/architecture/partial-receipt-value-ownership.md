# Partial receipt value ownership

`projectPartialWriteReceipt` first copies the binding, the fields used by each
plan action, and the fields used by each evidence event. Validation and
projection then use those captured values. Create entries contain only `key`,
`digest` and `action`; update and no-op entries also contain their validated
`id`. Caller extras are not carried into pending, remaining or first unresolved
results. Missing elements in either input array are rejected.

Readback identity, key and digest are captured once. A changing property getter
therefore cannot make validation accept one value and verification record
another. Repeated observation IDs are still rejected, and identical evidence
replay remains idempotent. A missing or mismatched readback leaves a started
mutation pending until matching evidence is supplied; the verified counts and
first unresolved entry are recomputed from that replay.

This ownership boundary does not change the paced writer contract. The writer
still records each start before dispatch, performs the same readback, and
projects the receipt after each transition. The projector remains an offline
projection and does not add retries or change user-facing wording.
