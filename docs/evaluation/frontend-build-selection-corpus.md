# Frontend build selection corpus v1

This offline synthetic evaluation exercises `projectFrontendBuildAnnotations` with
normalized check annotation snapshots in
[`frontend-build-selection-corpus-v1/corpus.json`](../../fixtures/evaluation/frontend-build-selection-corpus-v1/corpus.json).
The four authored cases include crossed app/run identities with similar messages, a
multiline finding intersecting a changed line, an unselected stale result, a selected
clean run, ambiguous duplicate evidence, incomplete coverage and missing coverage.
Expected severity, location, app/run identity and change labels are stored separately
from the projector output. The test requires the exact case inventory and matches labels
one to one, so duplicate observations cannot satisfy repeated expected labels.

Across the two countable expected diagnostics, there are 2 true positives, 0 false
positives and 0 misses: precision is 2/(2+0) = 1.00 and recall is 2/(2+0) = 1.00.
Denominators are the two projected observations for precision and the two authored
diagnostic labels for recall. One case has incomplete coverage and one has missing
coverage; missing coverage is recorded as unavailable, separately from the selected
clean case. The incomplete case also preserves one unresolved annotation while
projecting its independently countable diagnostic.

Run from the repository root with Node 24 and dependencies installed:

```sh
pnpm --filter @ctr/evidence exec vitest run test/frontend-build-selection-corpus.test.ts --maxWorkers=1 --disableConsoleIntercept
```

This measures deterministic projection behavior over synthetic snapshots only. It does
not run a frontend build locally or establish that any fixture check actually ran.
Live GitHub sourcing, authorization and the external specialist evaluation floor remain
open for their respective integration and policy owners.
