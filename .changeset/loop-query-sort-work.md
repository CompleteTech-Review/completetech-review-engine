---
'@ctr/evidence': patch
---

Add an internal offline PerfLens comparator for repeated reads that acquire a sort without a matching ordered access path, distinguishing newly unsupported sorts from existing ones, single reads, supported ordering, and unavailable planner evidence with model-inferred results.
