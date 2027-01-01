---
'@ctr/evaluation': patch
---

Add an offline clean-case false-block repeatability helper (`cleanCaseRepeatability`) that groups validated recorded receipts by corpus, versioned agent/preset/model, discipline and case ID, preserves incomplete runs separately, rejects contradictory clean labels, and reconciles per-case totals with discipline and grouped receipt totals.
