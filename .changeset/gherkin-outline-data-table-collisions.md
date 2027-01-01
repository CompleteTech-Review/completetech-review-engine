'@ctr/evidence': minor
---

Add an internal offline SpecTrace helper to detect distinct Scenario Outline example rows that expand to identical step text and ordered data table cells. It reuses example binding and requirement attribution, reports bounded row-coordinate pairs without cell values, and keeps evidence capped at `model_inferred`.
