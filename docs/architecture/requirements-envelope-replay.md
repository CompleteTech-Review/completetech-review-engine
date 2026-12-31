# Requirements envelope boundary and replay test

`packages/review/test/requirements-envelope-replay.test.ts` exercises the interaction
between linked requirements, admitted head files, real TypeScript symbol observations,
and the shared v1 context byte limit.

It complements `packages/review/test/shared-pr-context-consumer.test.ts`, which covers
the bare envelope limit and oversized requirements sections separately.

## Local command

From the repository root, run only this test file with one worker:

```bash
pnpm --filter @ctr/review exec vitest run --maxWorkers=1 test/requirements-envelope-replay.test.ts
```

Because the test imports the built consumer (`../dist/shared-pr-context-consumer.js`)
so `observeSymbolFile` executes its real Node worker thread, build `@ctr/review` first
if `dist/` is absent or stale:

```bash
pnpm --filter @ctr/review build && pnpm --filter @ctr/review exec vitest run --maxWorkers=1 test/requirements-envelope-replay.test.ts
```

## What the test establishes

- Uses the real first creation path (`consumeSharedPrContext` in
  `dist/shared-pr-context-consumer.js`) with admitted TypeScript files, real symbol
  observations from the worker, and a pinned requirements loader returning multiple
  items out of ID order.
- Includes 2-byte, 3-byte, and 4-byte UTF-8 characters plus JSON-escaped quotes,
  backslashes, tabs, and newlines so encoded UTF-8 byte length exceeds UTF-16 code unit
  length.
- Derives the byte budget directly from the actual v1 encoded output and confirms:
  - an exact-fit request commits the expected digest and bytes;
  - a one-byte excess fails with `budget_exceeded` and leaves the repository empty
    with no partial commit;
  - retrying at the same budget with corrected input commits the expected bytes and
    SHA-256 digest;
  - replaying returns the identical committed artifact without calling the
    requirements loader again;
  - revoking capture access blocks reuse before touching the repository or loader, and
    restoring access still serves the original immutable artifact without reloading.

Serialization, the v1 envelope schema, and retention behavior remain unchanged.
