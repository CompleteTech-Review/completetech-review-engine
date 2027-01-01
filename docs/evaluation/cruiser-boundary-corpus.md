# ArchGuard cruiser boundary corpus v1

The nine fixed cases in `fixtures/evaluation/cruiser-boundary-corpus-v1/corpus.json`
exercise `compareCruiserBoundaries` using decoded dependency-cruiser inventory
shapes. The seeded case keeps one forbidden `(rule, source, target)` violation,
adds a second rule on the same edge, and repairs another edge. The corrected case
removes the seeded violations; separate cases cover reordered modules, independent
clean revisions, and a clean head with persistent debt. Missing local targets and
incomplete extraction are represented on each revision side and reported as
unscored with their reasons.

Replay from the repository root with Node 24 and dependencies installed:

```sh
pnpm --filter @ctr/evidence exec vitest run test/cruiser-boundary-corpus.test.ts --maxWorkers=1 --reporter=verbose
```

Labels are independently written full deltas, matched one to one by status, rule,
source, and target. The test also perturbs a rule label and observes an extra and a
miss. Across the four complete cases with findings, the current local score is 4
true positives, 0 extras, and 0 misses (precision 1, recall 1). Four incomplete
cases are unscored: missing local target on base and head, and extraction gap on
base and head. Every result is checked against the `static_tool` evidence ceiling.
No dependency-cruiser process is invoked.

These measurements cover only the fixed synthetic inputs to this bounded helper.
They do not measure inventory extraction, live repositories, the ArchGuard agent,
or review quality. They are not a quality floor or CI policy; companion evaluation
data, floors, and CI policy remain unchanged.
