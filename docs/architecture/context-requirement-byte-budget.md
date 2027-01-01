# Linked requirements byte budget evidence

This note records the offline byte-budget evidence added in
`packages/review/test/context-requirement-byte-budget.test.ts` for the optional
`requirements` section in `consumeSharedPrContext`. It supplements the
[shared PR context artifact contract](shared-pr-context-artifact.md) without
changing the `ctr-shared-pr-context-v1` codec, default `unknown` behavior, or
source policy.

## Scope and fixtures

The suite exercises `consumeSharedPrContext` with a trusted synthetic
admitted-capture reader, a trusted synthetic
`TrustedSharedContextRequirementsLoader`, and an in-memory repository that
records first creation attempts and commits per `(tenantId, runId)` key:

- **Item ID and text limits:** An item with a 256-byte UTF-8 `id` and a
  16,384-byte UTF-8 `text` containing combining characters (`e\u0301`,
  `o\u0308`, `n\u0303`), newlines (`\n`, `\r\n`), quotes (`"`), backslashes
  (`\`), CJK text, and 4-byte emoji, plus a second unsorted item. JSON escaping
  expands control characters, quotes, and backslashes so the serialized section
  is strictly larger than the raw UTF-8 text length.
- **Maximum item count:** 1,000 items (the v1 item-count limit) carrying
  combining characters, newlines, quotes, backslashes, and multibyte characters.
- **Over-limit item text:** A requirement item whose raw UTF-8 `text` is
  16,385 bytes is rejected before commit and leaves the key reusable.
- **Default and failure paths:** Omitting the loader preserves
  `requirements.status === 'unknown'` (with no `items`, `sourceId`, or
  `sourceDigest`), `symbols.status === 'partial'`, and
  `evidence.status === 'unknown'`. A failed loader call leaves the key absent
  and reusable; a subsequent authorized replay rechecks the capture reader and
  skips the loader.

## Boundary checks

For both the item-limit and 1,000-item fixtures, the suite:

1. Runs a successful baseline fixture and records the exact encoded UTF-8 byte
   length (`artifact.byteLength`).
2. Repeats on a fresh `runId` key with `budgetBytes` equal to that exact byte
   length and confirms first creation succeeds.
3. Repeats on a fresh `runId` key with `budgetBytes` one byte below and
   confirms rejection with `reason: 'budget_exceeded'` while leaving the key
   absent and reusable.
4. Independently checks `Buffer.byteLength(encodedContext, 'utf8')`, the
   SHA-256 `contextHash`, the `ctr-shared-pr-context-v1\n` domain prefix,
   sorted item preservation, `sourceId`, `sourceDigest`, and binding fields.
5. Replays an authorized read on the committed key to confirm the reader is
   rechecked while the requirements loader is skipped, and confirms a revoked
   reader blocks replay without invoking the loader.

## Limits of local evidence

- All runs use an in-memory repository and synthetic admitted-capture reader
  and requirements loader. No PostgreSQL database, encryption envelope,
  retention expiry, Temporal workflow, S3 store, or GitHub API is exercised.
- The 1,000-item fixture fits within the 4 MiB default worker budget because
  each item's text is short. One thousand items all at the 16,384-byte text
  limit would exceed both the 4 MiB worker budget and the 8 MiB encoder ceiling
  and are not tested as a passing fixture.
- No production planner requirements source is selected here, and synthetic
  `sourceDigest` verification does not establish external provenance authority.
- Full `#343`, `#789`, database-backed integration tests, and existing
  owner/security/privacy/legal/live gates remain open.
