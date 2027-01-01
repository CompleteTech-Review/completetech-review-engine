---
'@ctr/evidence': patch
---

Add internal `ingestCheckAnnotationsWithInventoryRecheck` wrapper to verify the revision and scope of the caller's annotation inventory snapshot before and after `ingestCheckAnnotations` reads.
