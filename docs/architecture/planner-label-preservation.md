# Planner label preservation readback

`verifyPlannerLabelPreservation` recomputes additive proposals from the approved
entries and a complete prior repository observation. It then checks a fresh,
complete observation of the same repository. Every prior label is checked by
exact key, stable ID, and digest, including customer labels that were not in the
proposal. New labels may appear during the interval and remain untouched.

The result reports missing, replaced, and modified labels separately. A
proposed creation is verified only when its exact key appears with the expected
digest and an ID unique in the fresh inventory. A proposal already classified
as a conflict from the prior observation stays unresolved even if its name is
present in the fresh observation. Matching additive reruns converge to `reused`
when replanned from the new complete observation.

This helper is offline evidence only. It makes no write calls, forced edits, or
automatic repairs. It cannot prove that the observation came directly from
GitHub, that pagination was complete at the source, that a matching label was
created by this plan, or that the inventory remained unchanged after readback.
The caller must provide trusted repository bindings and fresh complete
observations; any reported conflict or preservation failure requires an
explicit owner or operator decision.
