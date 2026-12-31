---
'@ctr/evidence': patch
---

Add an internal coverage-islands helper in `@ctr/evidence` that groups changed files and tests connected by positive recorded coverage on changed lines via a bipartite graph over `buildTestpilotLineMap`, without materializing file pairs or expanding ranges.
