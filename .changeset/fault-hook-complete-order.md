---
'@ctr/review': patch
---

Require strict position order across setup, matching trigger, evaluated recovery (`passed` or `failed`), and verified teardown in `assessFaultHookPhaseOrder`, while preserving passed recoveries as evaluated checks and leaving the unpositioned adapter unchanged.
