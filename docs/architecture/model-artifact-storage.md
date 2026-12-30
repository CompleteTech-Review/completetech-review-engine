# Internal model artifact storage

The internal `createModelArtifactStorage` writer stores a prompt or response only
when its caller has already authorized that artifact and has explicitly opted in
to collection. It is not connected to normal review execution, provider calls,
exports, or telemetry. The caller supplies tenant, run, reviewed head, artifact
identity, expiry, kind, and bytes. Invalid or expired bindings fail before object
storage is touched.

Each kind has a distinct location below its tenant namespace. The writer places a
kind discriminator and the bytes inside the envelope's authenticated plaintext;
tenant, run, head, artifact ID, digest, and expiry are authenticated by the
existing envelope. Conditional creation prevents replacement. Before returning a
receipt, the writer reads the object, opens the envelope against the requested
metadata, and compares the exact kind and bytes. Concurrent duplicate writes
succeed only when the stored bytes match. Reusing an identity with different
bytes returns a generic conflict. Receipts and errors contain no body.

The plaintext limit includes the one byte kind discriminator, so a body can be at
most one byte smaller than `MAX_EVIDENCE_PLAINTEXT_BYTES`. Readback and envelope
failures do not acknowledge storage, and errors do not include adapter error
messages or artifact contents.

This is an offline storage primitive, not a collection policy or retention
system. Before enabling collection, the owner must approve the applicable
retention period, deletion and purge path, access policy, and operational
ownership. Per-tenant key custody and no-downtime rewrapping also remain subject
to the envelope issue's owner decision. No production activation or live storage
has been verified here.
