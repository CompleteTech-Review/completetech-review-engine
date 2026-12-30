---
'@ctr/evidence': patch
---

Add an internal offline SpecTrace helper to adapt caller-supplied Gherkin step doc string placeholder locations to the existing outline example binding and requirement trace logic, reporting unbound placeholder names per Examples block with `model_inferred` attribution, never emitting text or example values, and keeping missing doc string parse information distinct from a successful binding.
