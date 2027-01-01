# Requirements Unicode roundtrip

`packages/review/test/requirements-unicode-roundtrip.test.ts` exercises v1
requirements provenance through `consumeSharedPrContext` and
`buildSharedPrContext` using synthetic multilingual fixtures and an in-memory
keyed repository. It verifies the existing validated requirements fields with
composed (`caf\u00e9`, NFC) and decomposed (`cafe\u0301`, NFD) characters,
non-BMP code points (`\u{1F680}` and `\u{1D546}`), multilingual scripts, and
escaped line breaks (`\n`, `\r\n`, `\r`).

The test checks the serialized `auxiliary.requirements` section, independent
UTF-8 byte length (`Buffer.byteLength`), and SHA-256 hash against the returned
artifact fields, confirming multi-byte UTF-8 encoding differs from UTF-16 length
and that line breaks remain JSON-escaped. Calling `buildSharedPrContext` twice
over identical bindings with NFC versus NFD text retains each exact source
string and produces distinct byte counts and hashes.

Replay under the same `(tenantId, runId)` key rechecks capture authority via
the reader, does not invoke the requirements loader again, and returns the exact
original bytes even after the fixture text, normalization, `sourceId`, and
`sourceDigest` change. Invalid inputs containing unpaired high or low surrogates
(in `sourceId`, item `id`, or item `text`) or NUL characters are rejected by
both the consumer and the builder without committing to the repository, leaving
the key eligible for a subsequent valid retry. Omitting the loader preserves the
`unknown` requirements default with no `items`, `sourceId`, or `sourceDigest`,
and keeps `symbols` at `partial` and `evidence` at `unknown`.

This is offline evidence using fake admitted-capture readers, loaders, and an
in-memory repository. It does not change production character rules, loader
defaults, symbol behavior, or the storage contract, and it does not exercise
live Postgres, Temporal, S3, or GitHub CI integration.
