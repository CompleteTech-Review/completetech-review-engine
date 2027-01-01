---
'@ctr/evidence': patch
---

Add a package-private offline SpecTrace helper to detect changes, additions, and removals of exact caller-declared Gherkin `DocString` media labels across explicitly corresponded traced steps without copying DocString bodies, distinguishing removed declarations from unavailable attachments and keeping all outputs deterministically ordered and capped at `model_inferred`.
