# Executed ESLint ARIA attribution corpus v1

This offline corpus exercises `mapExecutedEslintAriaEvidence` with synthetic
ESLint JSON, an independently supplied versioned mapping, and independently
labeled observations. Its six cases cover a mapped violation on changed code,
an unrelated unmapped rule on the same changed line, repeated rule IDs in
different files, missing coordinates, clean output, and incorrect tool
provenance. Only the existing `jsx-a11y/alt-text` to WCAG 1.1.1 test mapping is
used; the unrelated synthetic rule has no WCAG association.

Run from the repository root with Node 24 and dependencies installed:

```sh
pnpm --filter @ctr/evidence exec vitest run test/aria-rule-attribution-corpus.test.ts --maxWorkers=1 --disableConsoleIntercept
```

The test checks the exact case IDs, mapping version, status, incomplete reason,
unlocatable count, changed-line membership, and rule, path, line, mapping, and
WCAG attribution. Labeled observations match actual diagnostics one to one, so
duplicate observations cannot reuse a label. A deliberately altered rule label
is rejected by that matcher.

The three located-observation cases contain five labels and produce 5 true
positives, 0 false positives, and 0 false negatives: precision is 5/5 = 1 and
recall is 5/5 = 1. The missing-coordinate case is incomplete and cannot be
scored; wrong tool provenance is rejected before mapping and cannot be scored.
The clean-output case has no labeled observations, so precision and recall are
unavailable because both denominators are zero. Clean output makes no WCAG
conformance claim.

These measurements apply only to this synthetic adapter corpus. They do not
measure ESLint execution, extraction, review quality, an AccessFirst manifest,
the external evaluation repository, or a live pull request. The blocked seeded
defect/clean PR evaluation, owner-set per-agent floor, and regression gate remain
open; no production code, official floor, or external repository was changed.
