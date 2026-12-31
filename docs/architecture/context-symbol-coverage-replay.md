# Context symbol coverage replay

The replay suite in
[context-symbol-coverage-replay.test.ts](../../packages/review/test/context-symbol-coverage-replay.test.ts)
records what symbol coverage `consumeSharedPrContext` preserves during creation
and replay of a shared PR context artifact across a mixed change set. Parsing
rules, trusted source contracts, and production routing are unchanged.

## Observable coverage

- **Eligible file filter and cap:** Only non-removed files with non-null content
  and extensions matching `.js`, `.jsx`, `.mjs`, `.cjs`, `.ts`, `.tsx`, `.mts`,
  or `.cts` (case-insensitive) reach `observeSymbolFile`. At most 20 eligible
  files are attempted per artifact build; later eligible files are skipped
  without error. Removed files remain in `headFiles` with
  `availability: 'unavailable'`.
- **Recoverable observer failures:** A `SymbolFileError` counts toward the 20
  eligible file cap, is absorbed without aborting artifact creation, and emits
  no items for that file. Non-`SymbolFileError` exceptions abort creation and
  leave the repository uncommitted.
- **Real TypeScript fixture mapping:** Running the built consumer against a
  small TypeScript fixture confirms exact paths, 1-based inclusive line ranges,
  canonical sorting by `id`, and deterministic IDs derived from
  `sha256("ctr-symbol-file-item-v1\n" + JSON.stringify([path, kind, label, start, end]))`.
  The `\n` in the prefix represents one line feed (U+000A).
  Syntactically invalid TypeScript files fail recoverably in the worker without
  preventing valid siblings from being mapped.
- **Omitted declarations:** Imports, nested functions, class methods, and
  namespaces are not emitted by the top-level observer.
- **Status and provenance:** `auxiliary.symbols` is always marked `partial`
  with `sourceId: 'typescript-top-level-head-files-v1'` and
  `sourceDigest` equal to `captureContentHash`. `requirements` (when no loader
  is passed) and `evidence` remain `unknown`.
- **Aggregate item limit:** Exactly 1000 symbol items across eligible files are
  accepted. Reaching 1001 throws `Shared context symbol limit exceeded` before
  observing further files and leaves the repository uncommitted.
- **Cancellation midway:** Aborting the `AbortSignal` during observation stops
  the loop before observing subsequent files, propagates the abort reason, and
  leaves the repository uncommitted so a later run can succeed.
- **Replay after renewed authorization:** A revoked capture read rejects before
  repository access or parsing. Once authorization is renewed, the consumer
  rechecks capture authority and returns the exact committed artifact (bytes,
  digest, symbol IDs, and capture hash) without reparsing.

## Limits

- **Absent content on non-removed files:** `consumeSharedPrContext` skips
  calling `observeSymbolFile` when `file.content === null`, but
  `buildSharedPrContext` rejects non-removed files with `null` content as
  `invalid_input`. Only `removed` files may carry `null` content in a committed
  v1 context artifact.
- **Partial symbol coverage only:** The 20-file cap, top-level-only AST scope,
  unsupported extensions, and recoverable worker failures mean neither empty nor
  non-empty `symbols.items` proves complete repository symbol coverage.
- **No cross-revision identity or live provenance:** Symbol IDs bind path,
  kind, label, and UTF-16 offsets within the supplied head file; they are not
  stable across edits. Neither the source digest nor the replay harness
  authenticates Git content, tenant authority, or live persistence.
- **Offline scope:** This replay uses an in-memory repository and either a
  deterministic observer double or the local Node worker. Live Postgres/S3
  storage, real snapshot admission, requirements/evidence producers, and full
  issue `#343` acceptance remain open.
