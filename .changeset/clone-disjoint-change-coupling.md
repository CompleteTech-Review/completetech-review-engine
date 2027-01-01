---
'@ctr/evidence': patch
---

Add an internal offline helper that flags equal-length jscpd clone pairs where both
copies changed at disjoint relative line offsets as a static review cue, and reports
unequal-length pairs as unassessed.
