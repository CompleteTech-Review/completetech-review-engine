---
'@ctr/review': patch
---

Bind each k6 stress `evidenceRef` to a single canonical claim in `assessScaleArchitectStressAssertions` so incompatible reuse across assertions, findings, execution scopes, or run/outcome states cannot promote a finding, while deduplicating exact repeats deterministically and preserving disagreement handling for independent references.
