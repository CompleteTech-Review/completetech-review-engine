---
'@ctr/evidence': patch
---

Add an internal offline SignalWatch comparison between static Prometheus alert label declarations and caller-decoded `promtool` expected label sets, producing deterministic `static_tool` observations without executing PromQL or reporting test failures.
