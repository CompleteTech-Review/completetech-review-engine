---
'@ctr/worker': patch
---

Join independently collected TestPilot test-to-check links only after current-head evidence is assembled, then recheck pull request identity and head after the asynchronous link read. Preserve coverage when links or check inventory are unavailable and keep all results at `model_inferred`.
