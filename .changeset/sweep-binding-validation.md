---
'@ctr/worker': patch
---

Reject blank or whitespace-padded tenant, installation, and repository bindings during offline open pull request sweeps before inventory lookup or admission. Valid opaque identifiers are preserved unchanged, and failed rows can be retried on later sweeps.
