---
'@ctr/evidence': patch
---

Add internal `assessArchUnitRuleInventory` helper to detect missing, skipped, observed, and ambiguous ArchUnit rule executions per module from an authorized rule inventory and normalized attributed JUnit reports while reusing `assessArchUnitModuleEvidence` for finding promotion.
