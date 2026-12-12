# Shared PR context artifact

The internal artifact contract reuses the [v1 context encoder](shared-pr-context.md).
A caller supplies the authorized run binding and byte budget, a trusted
repository adapter, and a lazy loader for the admitted capture, symbol map,
linked requirements and evidence summary. The artifact contains the encoder's
exact UTF-8 context, format version, byte count and SHA-256 digest.

The repository key is the pair of tenant ID and run ID. Snapshot, head, repository,
pull request and installation are part of the encoded binding and must match the
request on every read. A changed binding is a conflict for that key. The adapter
serializes the absent-key path, calls the loader and encoder once while a
creation is in flight, and returns the first committed artifact to all later
callers. A failure before commit permits another attempt. After a commit, a
retry reads the same artifact even if the original response was lost.

The resolver checks the stored version, byte count, digest and complete binding
before returning a frozen, detached result. A caller with a smaller budget
receives a budget error if the stored bytes exceed it. A failed read leaves the
committed artifact in place. The adapter must restrict access to the authorized
tenant and run, store only the resolver's encoder output and preserve the original
bytes. Source provenance and access authority remain the caller's responsibility.

The in-memory test adapter demonstrates the contract with inert fixtures.
Production acceptance for #343 still requires trusted readers and auxiliary
producers, a durable adapter qualified for concurrent and interrupted runs, and
an actual consumer that reuses the committed artifact. #789 and the existing
human, security, legal, privacy and live acceptance gates remain open.
