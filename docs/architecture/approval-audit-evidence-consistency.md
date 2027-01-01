# Approval audit evidence consistency

`decidePlannerApproval` captures the actor, requested and current draft bindings,
and permission evidence before evaluating the decision. The permission actor,
repository, value and observation time used for authorization are the same values
projected into the audit record, so mutable input properties cannot make a
returned approval disagree with its evidence.

Permission evidence remains bounded: permission strings longer than 256
characters are recorded as `null`, while a read-only value is retained as denial
evidence. Observation times are recorded only when they are nonnegative safe
integers; invalid values are `null`. Exact matching writer approval still waits
for audit persistence, and stale drafts or rejected audit writes return no
approval. This is an offline helper check and does not change roles, live
authorization or planner writes.
