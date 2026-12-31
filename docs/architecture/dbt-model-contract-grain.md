# dbt model contract grain

`compareDbtModelContractGrain` compares caller-normalized primary-key declarations in two complete dbt model inventories. Models are matched by exact `uniqueId`, including the caller's version identifier. A declaration is considered only when the caller marks it enforced. Column-level declarations and a table-level declaration resolve to sets of column names; declaration order does not affect the comparison. If enforced declarations at the two levels disagree, the model is uncomparable.

For retained models with available column inventories and consistent enforced declarations on both sides, the helper reports sorted added and removed key members and the source line numbers of declarations on each side. A model missing from head is not retained. Models without an enforced declaration on either side do not produce a grain change. Missing extraction metadata, declared key members absent from the supplied column inventory, and incomplete overall coverage prevent a comparison.

This is a bounded internal helper in `@ctr/evidence` and does not change shared exports or runtime wiring. Inputs are capped at 5,000 models per inventory, 20,000 columns and 10,000 declarations across both inventories, and 20,000 declared key members. Model IDs and column names are limited to 512 characters; model IDs use the supported dbt identifier syntax. Each declaration must have a positive source line number.

The helper trusts the caller's normalization and enforcement labels. It does not parse dbt project files, infer warehouse enforcement, inspect database rows, prove key uniqueness, run dbt or tests, or detect changes in generic data tests. Its output is `model_inferred` evidence about supplied contracts only.
