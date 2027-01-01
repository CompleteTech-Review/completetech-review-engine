# Requirements and symbol failure replay

The replay suite in
[requirements-symbol-failure-replay.test.ts](../../packages/review/test/requirements-symbol-failure-replay.test.ts)
exercises first creation of a shared PR context artifact when a valid
linked-requirements load succeeds and `observeSymbolFile` fails on a later file.
It uses the real `consumeSharedPrContext` and `resolveSharedPrContextArtifact`
paths with an in-memory repository, a recording requirements loader, and a
controlled symbol observer double. The v1 format, production loaders, and symbol
limits are unchanged.

## Failure contrasts after one successful file

- **Recoverable `SymbolFileError`:** A `SymbolFileError` on the second file is
  absorbed while observation continues to the third file. The artifact commits
  with `auxiliary.symbols.status: 'partial'`, omitting items from the failed
  file, while preserving the exact validated `auxiliary.requirements`
  provenance (`sourceId`, `sourceDigest`, and canonically sorted `items`),
  encoded UTF-8 byte length, and SHA-256 context hash. A later authorized
  replay returns those exact bytes without reloading or reparsing.
- **Cancellation (`AbortSignal`):** Aborting the signal after the first file
  stops symbol observation before the third file, propagates the abort reason,
  and leaves the in-memory repository uncommitted. If cancellation occurs
  simultaneously with a `SymbolFileError`, cancellation takes precedence and
  nothing is stored.
- **Fatal observer error:** Throwing a non-`SymbolFileError` exception on the
  second file stops observation before the third file, propagates the original
  error, and leaves the repository uncommitted.

## Retry and winning artifact survival

After either cancellation or a fatal observer error, retrying the same run key
with a different valid `sourceDigest` commits the retry artifact as the sole
stored entry. Subsequent authorized reads return that winning artifact (exact
bytes, hash, and retry requirements digest) without invoking the requirements
loader or symbol observer again. Revoking capture authority blocks replay
without invoking the loader or observer; renewing authority returns the winning
artifact.

## Limits

- This suite runs offline with an in-memory repository and a controlled symbol
  observer mock. It does not test durable PostgreSQL/S3 persistence, live
  snapshot admission, real worker isolation, or production requirements/evidence
  producers.
- Full `#343` acceptance and production source selection remain open.
