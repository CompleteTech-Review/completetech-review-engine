# Syft artifact byte ownership

`storeSupplySbom` snapshots every identity field once before validating or comparing it. The execution identity and storage acknowledgment are handled the same way, so a getter that changes its answer cannot separate the validated identity from the one used for storage or receipt matching. Getter failures and malformed identities map to the existing bounded request, artifact, and storage mismatch reasons.

The execution result's byte property is read once. The handoff checks the native typed array view length, then copies exactly that view's buffer, offset and length into newly owned bytes using typed array intrinsics. A custom iterator is not consulted, and bytes outside a sliced view are excluded. The digest, storage input and receipt size all derive from this owned copy.

Local recording-port tests cover changing identity and byte getters, a sliced view with unrelated surrounding bytes, custom iteration, and concurrent requests whose storage acknowledgments cross tenant scopes. The tests establish the handoff behavior only; they do not exercise SBOM parsing, storage readback or scanner execution.
