# ICU cardinal/ordinal switch corpus v1

This synthetic corpus evaluates `compareIcuSelectorKindDrift` using its existing
normalized FormatJS observation inputs. Labels are independently stored in the
fixture and replayed through the production comparator; no ICU parser or
message-text extraction is involved.

The corpus includes cardinal-to-ordinal and ordinal-to-cardinal transitions,
including nested branches. It reuses the same message key in multiple locales,
keeps a matching argument outside a changed branch, exercises two independent
changes in one message, and includes a clean case where branch order and
category spelling change while selector kind stays the same.

Each positive label is identified by target locale, message ID, enclosing
branch path, argument name, and source-to-target selector direction. The scorer
matches labels exactly and consumes each expected label at most once. Positive
cases contribute to precision and recall; clean cases are checked separately
for false positives. Uncertain cases are replayed and required to return an
inconclusive status, but their findings are excluded from the score.

Repeated selector identities, unsupported observations, and missing branch
metadata are labeled uncertain. These inputs cannot establish a reliable
transition. The comparator also relies on caller supplied normalized metadata
and inventory completeness; this corpus does not validate an upstream parser,
prove that real locale inventories are complete, or establish translation
quality. It is synthetic evaluation evidence and does not set an agent floor
or exercise the companion evaluation repository or a live review pipeline.

Run the focused replay with:

```bash
pnpm --filter @ctr/evidence exec vitest run test/icu-cardinal-ordinal-switch-corpus.test.ts
```
