# Artifact key rewrap

`rotateEnvelope` is an internal, offline envelope operation. The caller supplies
the trusted tenant and artifact context, the approved current and replacement
key IDs, the `KeyService`, and a rewrap adapter. Rotation rejects an envelope
whose recorded key ID differs from the approved source. The adapter receives
only the wrapped data key, both key IDs, the authenticated key context and the
abort signal; cloud access and authorization remain caller responsibilities.

The operation first calls the regular authenticated read path on the original.
It then asks the adapter to rewrap the opaque data key and builds a candidate
that changes only `keyId` and `wrappedKey`. It opens the candidate through the
same authenticated path and compares the resulting plaintext bytes. Returned
plaintext buffers are cleared in all cases. The nonce, authentication tag,
ciphertext and context stay byte-for-byte represented as before, and the input
buffer is never mutated. A failed or cancelled attempt returns no candidate, so
the original remains readable and can be retried. During a rollout, readers
must continue accepting both approved key identities until the caller has
completed its migration policy.

Ready artifact metadata and its `cipherDigest` describe the exact stored
ciphertext bytes. Overwriting ciphertext after readiness would make that digest
false and would mutate immutable evidence lineage. This API therefore returns
replacement envelope bytes for a separate storage and metadata protocol; it
does not migrate stored objects or update ready rows. A no-downtime migration,
permissions, and cloud integration still require owner-approved design and
implementation outside this operation.

The local tests cover overlapping reads, repeat rotation, binding mismatch,
destination failure, cancellation, candidate verification and original-byte
preservation. They use injected key doubles and do not establish live KMS
behavior or production tenant authorization.
