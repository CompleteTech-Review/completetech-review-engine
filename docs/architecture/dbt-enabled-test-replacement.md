# dbt enabled test replacement evidence

`compareDbtEnabledTestReplacement` combines the existing dbt test coverage loss and
test enablement projections over one before/after manifest pair. It reports loss
only for supplied classified `(model_id, column_name)` coordinates. Test identity
uses dbt `unique_id`, including its package component, and a replacement must
directly depend on the exact model and name the exact column.

An enabled direct test with a different `unique_id` is an enabled replacement.
When replacements at that coordinate are all disabled, the status is
`disabled-replacements-only`. Unknown enablement or incomplete replacement
evidence yields `unresolved-replacement`. Tests that target only the model or a
sibling column do not count. Results carry `model_inferred`; they do not assert
equivalent test logic, successful execution, or that dbt ran. The individual
coverage-loss and enablement projections keep their existing contracts.
