# LocaleGuard bidi branch balance corpus v1

Run the local replay from the repository root with Node 24 and dependencies installed.

```sh
pnpm --filter @ctr/evidence exec vitest run test/bidi-branch-balance-corpus.test.ts --maxWorkers=1 --disableConsoleIntercept
```

The [ten synthetic cases](../../fixtures/evaluation/bidi-branch-balance-corpus-v1/corpus.json)
pair normalized message parts with hand-written status, uncertainty and diagnostic
labels. JSON decoding turns `\u2066` (LRI), `\u2067` (RLI), `\u2068` (FSI) and
`\u2069` (PDI) into literal controls. The test reports counts and uses known case
IDs for failures. It never prints message text, selectors or diagnostic objects.

## What the paths show

In `split-siblings`, the `one` branch opens an LRI and `other` supplies a PDI.
Joining them hides both defects. Each real path has one defect at message
segment 2, even though the opener is the first part of its branch. The repaired
version pairs the controls within each branch.

A separate test walk checks the labels by copying the current stack at each fork,
following the remaining message parts and starting fresh for each message.
Nested branches retain the top-level choice index. In `successive-choices`, two
of four paths balance. One leaves the shared FSI open at index 0 and another
has an unmatched PDI at index 4. The remaining cases check last-in-first-out
pairing around interpolation, adjacent messages that would cancel if joined,
ordinary Arabic and Hebrew text, and incomplete choices.

## Local results

Vitest calls [`analyzeLocaleBidiIsolateBalance`](../architecture/locale-bidi-isolate-balance.md)
directly. It checks validator version, `static_tool` evidence, status, uncertainty
and diagnostic order. Each label matches once within its case on the full
diagnostic, including code, message key, file, line, optional column, zero-based
segment index, isolate type and ordered branch path where present.

Five regressions and three clean controls yielded **9 true positives, 0 extras
and 0 misses**. Precision was 9 / (9 + 0) = 1 and recall was 9 / (9 + 0) = 1.
Both `incomplete-branches` cases were uncertain. The test checked their supplied
paths, including one diagnostic, and excluded both cases from all scored counts.

Moving the opener label to the sibling or using branch-local index 0 in
`split-siblings` leaves the count unchanged. Each perturbation scores 1 true
positive, 1 extra and 1 miss, giving precision and recall of 0.5. A repeated
finding also counts as an extra.

These measurements cover only the offline helper on decoded input. They say
nothing about parsing, interpolation values, rendered layout or specialist quality.
External corpus replay, an owner-approved quality floor and a manifest or prompt
regression gate remain separate work.
