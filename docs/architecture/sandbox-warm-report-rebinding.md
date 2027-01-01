# Sandbox warm report rebinding

`runToolPackReport` is exercised with `createCachedToolPackExecutor` wrapping
`createOfflineToolPackExecutor` and a recording local sandbox backend. The first
and second admitted snapshots share tenant, tool version, trusted configuration
digest and blob digest, while their run IDs, heads, snapshot IDs, artifact IDs
and changed lines differ.

The warm run reuses the root independent report bytes and skips a second backend
acquisition. The runner still calls ingestion for each request, creating each
receipt from that request's snapshot and selecting that request's changed lines.
The test checks the second ingestion binding, tool-pack snapshot and normalized
change classification against a cold execution of the same second request. It
also verifies one disposal per acquired session. Changing the content hash or
tenant causes a cache miss and a new acquisition.

Replay the focused evidence with:

```bash
pnpm --filter @ctr/evidence exec vitest run test/sandbox-warm-report-rebinding.test.ts
```

Then run the repository gate with `pnpm verify`.

This is offline evidence from a recording backend and synthetic ESLint JSON. It
does not execute a sandbox process, verify a production backend's isolation or
snapshot binding, establish trusted digest derivation, or prove that any real
tool report is fully determined by the cache key. Backend and production cache
wiring remain unverified.
