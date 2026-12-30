# Terraform change attribution corpus v1

The fictional TFLint SARIF reports in
`fixtures/evaluation/terraform-change-attribution-corpus-v1/corpus.json` are replayed
through `projectTerraformLintEvidence`. The first two cases keep the report byte
content equivalent while moving changed line ranges between `infra/modules/a/main.tf`
and `infra/modules/b/main.tf`, which share the basename `main.tf`. Expected labels
were authored from the synthetic inputs independently of projector output. They
score rule ID, complete repository path, inclusive start and end lines, and the
changed, unchanged, or uncorrelated outcome. A multiline observation overlaps a
changed boundary, and two distinct rules share a location.

From the repository root with Node 24 and dependencies installed, run:

```sh
pnpm --filter @ctr/evidence exec vitest run test/terraform-change-attribution-corpus.test.ts --maxWorkers=1
```

The replay matches observations one to one per case. Across seven expected
observations it yields 7 true positives, 0 false positives, and 0 false negatives:
precision is 7 / 7 = 1 and recall is 7 / 7 = 1. A wrong rule label yields a false
positive and a miss; a duplicate observation counts as an extra. A clean report has
no observations and is not used to claim a positive precision or recall score. A
finding in a file omitted from inventory is uncorrelated. A separate
`tflint-errors` run is rejected and cannot be credited as clean. Free-form SARIF
messages are excluded from projected output.

This small local corpus checks projection and attribution for synthetic reports.
It does not run TFLint, authenticate execution provenance, bind inputs to a live
reviewed snapshot, represent external Terraform projects, or evaluate an
InfraSentry model. It sets no quality floor and changes no CI policy; those broader
measurements and decisions remain with their owners.
