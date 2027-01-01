# CleanCode deterministic baseline corpus v1

This synthetic, independently labeled corpus in
`fixtures/evaluation/clean-code-baseline-v1/corpus.json` exercises
`correlateCloneBlocks` on caller-normalized jscpd pairs over several
changed-line maps. It contains no production data and excludes raw source
analysis.

Case IDs and literal expected outputs are part of version 1; use a new version
for incompatible changes. The helper already supported these behaviors before
this corpus was added.

## Covered cases

- `unrelated-old-clone` (clean): an old duplicate pair outside the changed file
  yields no diagnostics.
- `one-sided-edit` (seeded): only one side of the pair intersects changed lines;
  both inclusive spans and each side's `overlapsChangedLines` flag are checked.
- `corrected-revision` (clean): after removing the clone, changed lines yield no
  diagnostics.
- `boundary-touch` (seeded): two pairs check inclusive range boundaries
  (touching the end and start lines overlaps; adjacent lines outside the range
  do not).
- `both-sides-edited` (seeded): a reversed same-file pair and its duplicate
  collapse deterministically into one diagnostic with both sides overlapping.
- `caller-claimed-origin` (seeded): valid location with untrusted caller claims
  (`source: 'static_tool'`, `evidenceLevel: 'runtime_verified'`) and a raw
  `snippet` field; `origin: 'caller_claimed'` must keep evidence strength at
  `model` / `model_inferred` and omit the snippet text.
- `model-inferred-origin` (seeded): valid location with
  `origin: 'model_inferred'` must stay at `model` / `model_inferred`.

## Focused verification

Run locally from the repository root with Node 24 and pnpm:

```sh
pnpm --filter @ctr/evidence exec vitest run test/clean-code-baseline-corpus.test.ts --maxWorkers=1 --disableConsoleIntercept
```

## Scoring and measured counts

Every required case ID must be present with no missing, duplicate or unexpected
cases. Each case matches `correlateCloneBlocks` diagnostics one to one against
the literal labels by case ID, code, both inclusive spans (`path`, `start`,
`end`) and both `overlapsChangedLines` flags. Unmatched actual diagnostics are
counted as extras (false positives) and unmatched expected labels as misses.
Precision is `TP / (TP + extras)` and recall is `TP / (TP + misses)`; an empty
denominator is reported as `null`.

Evidence origin (`source` and `evidenceLevel`) is asserted independently of
location matching so that a correct location cannot conceal excessive evidence
strength.

Measured counts on the current corpus (7 cases, 5 `executed`, 2 non-executed):

- True positives: 6
- Extras (false positives): 0
- Misses: 0
- Precision: 1
- Recall: 1

The test also proves that missing required cases are rejected and that changing
one expected label (`overlapsChangedLines` in `one-sided-edit`) yields 5 true
positives, 1 extra, 1 miss, precision `5 / 6` and recall `5 / 6`.

## Limits

This corpus measures only the offline deterministic `correlateCloneBlocks`
helper on synthetic normalized jscpd pairs. It does not perform raw source
analysis, run jscpd or other Tier 0 tools, evaluate the CleanCode specialist
model or prompt, touch companion repositories or live services, or establish a
per-agent quality floor or CI regression gate. Those remain open for the owner
and their upstream dependencies.
