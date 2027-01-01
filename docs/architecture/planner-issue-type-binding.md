# Planner issue type binding

`preparePlanHierarchy` combines the offline hierarchy from `buildPlanHierarchy`
with issue type references from one complete `RepositoryInventorySnapshot`. The
caller supplies the intended repository and an explicit mapping from generated
levels (`epic`, `feature`, and `task`) to exact type names. The snapshot's
repository must match the intended repository, so names and IDs from another
repository cannot participate in resolution.

Resolution is performed afresh for each call against the observed `issueTypes`
stream. Exactly one type with the mapped name yields its observed ID. A missing
name, multiple observed types with that name, or one name mapped to multiple
levels produces an unresolved result with a reason; the component never creates
a type or substitutes a default. Multiple tasks mapped to one level share that
level's observed type ID. The existing scope issue remains the Program root and
has no generated issue type binding.

Hierarchy order comes from `buildPlanHierarchy`, which sorts siblings by stable
issue ID. Inventory pagination order does not affect binding because lookup is
by exact name and ambiguous matches remain unresolved. If a type ID changes
between inventory observations, the next call uses the newly observed ID; this
module has no cross-observation cache.

This is an offline proposal helper. It does not fetch inventory, establish
authorization, guarantee that observations remain fresh, approve a plan, create
issue types, or write to GitHub. The caller must obtain a complete snapshot for
the intended repository and decide the level-to-name mapping. The result does
not prove that the repository will accept the type IDs at a later write.
