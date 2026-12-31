---
'@ctr/evidence': patch
---

Add a bounded internal JourneyWise error feedback gap comparator that detects newly reachable error outcomes from explicit submit actions returning to editable states without declared error feedback, keeping results deterministic and capped at `model_inferred`.
