---
'@ctr/evidence': patch
---

Add an internal offline PerfLens analysis comparing nominal and usable query dispatch waves after accounting for explicitly reserved pool connections, separating blocked zero-capacity pools from finite delays and flagging regressions hidden by unchanged nominal capacity with model-inferred evidence.
