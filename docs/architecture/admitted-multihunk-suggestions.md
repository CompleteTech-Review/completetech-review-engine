# Admitted multi-hunk suggestions (offline evidence only)

This document describes the offline test in
[admitted-multihunk-suggestions.test.ts](../../apps/worker/test/admitted-multihunk-suggestions.test.ts)
for `previewAdmittedSuggestions` when identical line text appears in multiple hunks of the same
reviewed file (`CTR-E10-F03-T02`, #396).

> **Offline evidence only.** The test uses synthetic admitted captures and performs no GitHub
> API calls, database writes, worker activation, or live head checks. It does not prove live
> applicability or close #396 or milestone gates.

## Local Vitest command

From the repository root, with workspace dependencies built (`pnpm --filter @ctr/worker^... build`):

```bash
pnpm --filter @ctr/worker test test/admitted-multihunk-suggestions.test.ts
```

For single-worker memory-constrained runs:

```bash
pnpm --filter @ctr/worker exec vitest run --maxWorkers=1 test/admitted-multihunk-suggestions.test.ts
```

## Fixture layout

- **File:** `src/repeated-value.ts` (supported TypeScript extension; replacement text uses valid
  syntax that passes `sanitizePublishedText` verbatim without escaping).
- **Multibyte prefix:** line 1 is `// café résumé — 🧪`, whose UTF-8 byte length exceeds its
  UTF-16 code-unit length, which in turn exceeds its Unicode code-point count.
- **Deletion before hunk 2:** old line 4 (`const obsolete = 0;`) is deleted in hunk 1, so the
  identical change line `value = 1;` appears at right-side line **3** (old line 3) in hunk 1 and
  at right-side line **11** (old line 12) in hunk 2.
- **Untouched gap:** right-side lines 5 through 9 sit between the two hunks (old lines 6
  through 10).
- **Authorization boundary:** each test calls `previewAdmittedSuggestions` with a reader that
  allocates two separate equivalent `AdmittedCaptureRead` objects and verifies `read` is called
  twice while `close` is not called.

## What the test establishes

1. **Multibyte prefix stability:** the leading UTF-8 multibyte comment is preserved verbatim when
   line-based whole-line replacements are applied after it.
2. **Right-side targeting across identical hunks:**
   - Targeting hunk 2 (right-side line 11) emits a suggestion at `line: 11, side: 'RIGHT'` for
     the reviewed `commit_id`, and applying that block produces the exact prospective file with
     only line 11 changed to `value = 2;` while line 3 stays `value = 1;`.
   - Targeting hunk 1 (right-side line 3) emits a suggestion at `line: 3, side: 'RIGHT'` and
     applying it updates only line 3 to `value = 3;` while line 11 stays `value = 1;`.
3. **Ordinary comment on edit rejection:** a stale `expected` line (`value = 0;` instead of the
   head line `value = 1;`) at right-side line 11 keeps a valid inline comment without suggestion
   markup (`inline: 1, summaryOnly: 0`).
4. **Summary fallback on unprovable positions:**
   - A candidate range spanning the untouched gap between hunks (`startLine: 3` to `line: 11`)
     drops to summary-only (`inline: 0, summaryOnly: 1`, no inline comments).
   - A finding anchored on a line inside the untouched gap (line 6) drops to summary-only
     (`inline: 0, summaryOnly: 1`, no inline comments).
5. **No side effects:** every case asserts `payload.writes` is empty and uses offline dry-run
   composition only.
