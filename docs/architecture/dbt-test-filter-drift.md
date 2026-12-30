# dbt test filter drift

`compareDbtTestFilterDrift` compares caller-decoded dbt test and model nodes from
two inventories. It matches enabled test nodes only by stable dbt `unique_id`.
Before comparing filter configuration, both matched nodes must retain the same
explicit model ID and column name, and both dependency inventories must resolve
that model reference. A retargeted test is reported as incomparable for filter
coverage.

An absent `config.where` in a present configuration means the test is unfiltered.
An introduced explicit filter is a potential reduction in the population checked;
a removed filter is an expansion. Equal filter strings are unchanged, while two
different explicit filters are an opaque change because this helper cannot prove
which population they cover. Missing configuration, incomplete inventories, or
incomplete dependencies remain unknown. Disabled tests are ignored. Results are
sorted by stable test ID and contain only stable test, model, and column
references plus a categorical status. Filter text is never returned.

All results remain `model_inferred`. The helper consumes decoded metadata only;
it does not parse or execute SQL, run dbt, establish that a test ran or passed, or
prove actual row coverage. The caller is responsible for authenticating the
inventories and their completeness claim.
