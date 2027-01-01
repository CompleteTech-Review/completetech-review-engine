---
'@ctr/review': patch
---

Use syntax-only TypeScript parsing for `.d.ts`, `.d.mts`, and `.d.cts` files during dry-run suggestion validation instead of `ts.transpileModule`.
