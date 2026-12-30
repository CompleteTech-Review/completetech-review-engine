# Turn context verification with real shared PR artifacts

`packages/review/test/turn-context-real-artifacts.test.ts` exercises
`buildWorkflowTurnContext` with artifacts produced by `buildSharedPrContext`
rather than minimal stub base objects. All inputs are synthetic, and the
existing context formats (`ctr-shared-pr-context-v1` and
`ctr-workflow-turn-context-v1`) and 8 MiB size policy are unchanged.

## What the test suite verifies

1. **Base artifact integrity and decoding**: Builds a shared PR context
   containing a multi-file unified diff (removed, added and modified files),
   git blob SHA-1 verified head file entries, Unicode text, a partial `symbols`
   section referencing actual head files, and complete `requirements` and
   `evidence` sections. Independently verifies domain prefixes, UTF-8 byte
   lengths, SHA-256 digests (`contextHash` and `captureContentHash`), and exact
   budget boundary enforcement (`byteLength` succeeds; `byteLength - 1` throws
   `budget_exceeded`).
2. **Mode isolation with delimiter lookalikes**: Places distinct markers and
   strings that resemble serialized context prefixes and envelope JSON fields
   inside the base, prior transcripts and structured findings. Decodes the
   resulting turn bytes and verifies:
   - `fresh` carries only `formatVersion`, `mode` and `base`, with no transcript
     or finding markers.
   - `continued` carries only `formatVersion`, `mode`, `base` and its exact
     authorized `transcript`, with no finding or sibling transcript markers.
   - `findings-only` carries only `formatVersion`, `mode`, `base` and structured
     `findings` records, with no transcript markers.
   - Delimiter-like strings stay escaped data inside their originating field and
     are never promoted to envelope keys.
3. **Order independence for sibling turns**: Builds fresh, two distinct
   continued siblings and findings-only turns in forward order and in reverse
   order, confirming identical encoded bytes and byte lengths and confirming the
   shared base artifact is not mutated.
4. **Cross-head and cross-mode rejection**: Verifies that a `prior` binding,
   `findings` collection binding, finding record or request binding from another
   head SHA is rejected (`predecessor_mismatch` / `binding_mismatch`), and that
   undeclared mode fields (such as `prior` on `fresh` or `transcript` inside
   `findings`) fail strict schema validation.

## Provenance limits

These builders and tests verify **internal format consistency and isolation**,
not end-to-end provenance or authorization:

- **Caller authority**: Neither `buildSharedPrContext` nor
  `buildWorkflowTurnContext` authenticates its caller, verifies repository
  permissions or confirms that a run is authorized to read a source.
- **Source authenticity**: SHA-256 and SHA-1 checks detect inconsistent bytes
  relative to the supplied document, but do not prove that a diff, head file or
  auxiliary section originated from GitHub or an approved scanner.
- **Predecessor provenance**: Matching `tenantId`, `runId`, `headSha`, `turnId`
  and pinned model metadata does not cryptographically prove that a supplied
  transcript or finding record was produced by the claimed prior turn.
- **Content inspection**: `findings-only` enforces structured core finding
  records and rejects `transcript` fields, but does not inspect or sanitize
  free-text finding titles or bodies for copied transcript excerpts.
- **Unverified runtime paths**: Live workflow wiring (#792), Postgres, Temporal,
  S3 storage and model-provider integration are not exercised here. The original
  design specification remains unavailable as noted in the workflow turn context
  contract.
