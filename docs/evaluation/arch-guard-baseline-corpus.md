# ArchGuard deterministic baseline corpus v1

The seven independently labeled fictional cases in
`fixtures/evaluation/arch-guard-baseline-v1/corpus.json` exercise
`compareImportCycles` on revisions of caller-normalized multi-package graphs.
Labels are authored from the inputs, not generated from helper output. Keep case
IDs and label meanings stable within this version; use a new version for
incompatible changes.

Included cases:

- `new-beside-existing`: introduces a new `@acme/billing` / `@acme/notify` cycle
  beside an existing `@acme/legacy-a` / `@acme/legacy-b` cycle.
- `merged-existing`: merges two separate existing cycles into one new
  four-package cyclic component.
- `corrected-head`: breaks the `@acme/billing` / `@acme/notify` cycle cleanly.
- `existing-only`: carries forward an existing cycle with an acyclic incoming
  import and no new cycle.
- `self-import`: introduces a new direct self import on `@acme/analytics`.
- `existing-self-import`: carries forward an existing self import on
  `@acme/router` unchanged.
- `clean-dag`: adds only acyclic dependencies.

## Focused test command

Run from the repository root with Node 24 and pnpm:

```sh
pnpm --filter @ctr/evidence exec vitest run test/arch-guard-baseline-corpus.test.ts --maxWorkers=1
```

## Measured counts and scoring

The test runs the real `compareImportCycles` helper on every case, asserts the
`static_tool` evidence ceiling with no architectural verdicts, checks that each
returned component's members are sorted and unique, and verifies every witness
edge against the supplied head graph. Labels are matched one to one per case by
sorted component members, consuming each label at most once. Existing cycles are
checked separately from new cycles so a carried-forward cycle never counts as a
new regression.

Precision is `TP / (TP + extras)` and recall is `TP / (TP + misses)`; a zero
denominator is reported as `null`. Measured counts on version 1:

- New cycles: `truePositives: 3`, `extras: 0`, `misses: 0`, `precision: 1`, `recall: 1`
- Existing cycles: `truePositives: 3`, `extras: 0`, `misses: 0`, `precision: 1`, `recall: 1`

The test also rejects missing, empty, or duplicate cases, confirms a changed
label yields one extra and one miss, confirms duplicate actual components match
a label only once, and confirms a carried-forward existing cycle counted as new
yields an extra.

## Limits

This is a small offline deterministic regression corpus for
`compareImportCycles` on synthetic caller-normalized graphs. It does not measure
real-world architecture quality, import extraction, parser fidelity, provenance,
model output, or the full ArchGuard specialist. It produces no architectural
verdicts and sets no quality floor or regression gate. Companion evaluation
repositories, live pipeline evaluation, and owner decisions on per-agent floors
and CI policy remain open outside this change.
