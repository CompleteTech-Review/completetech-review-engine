# Linked requirements commit acknowledgement recovery

`packages/review/test/requirements-commit-ack-recovery.test.ts` exercises the
first creation path through `consumeSharedPrContext`, including the trusted
admitted reader and optional linked-requirements loader. Its repository double
retains the artifact produced by the create callback, then rejects the first
acknowledgement. On retry, the consumer performs a fresh capture authorization
read and the repository returns the retained artifact. The test changes the
loader's next answer and verifies that it is not loaded again: encoded bytes,
context hash, source digest, and capture content hash remain those of the
first committed artifact.

A second case revokes capture authorization on retry and confirms the loader
does not run. After authorization is restored, replay returns the same retained
artifact without another load. A control case fails before storage, so the
second attempt runs the loader again and commits that attempt's answer.

Run the focused local replay with:

```bash
pnpm --filter @ctr/review test test/requirements-commit-ack-recovery.test.ts
```

This is offline evidence from synthetic bindings, an admitted-reader double, a
synthetic loader, and an in-memory repository double. It covers the consumer's
authorization and immutable replay behavior under the modeled acknowledgement
failure. It does not establish database transaction durability, production
repository adapter behavior, production loader selection, or live GitHub
authorization. The v1 encoding, repository interface, symbol policy, and
production wiring are unchanged.
