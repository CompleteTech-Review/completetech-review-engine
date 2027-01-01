---
'@ctr/review': patch
---

Factor ShipReady required-check explanation formatting into one shared sanitized path and add the internal `explainShipReadyWithRevalidatedRequiredChecks` entry point backed by `assessRequiredChecksWithRuleRevalidation` and `ShipReadyRuleRevalidationReaders`.
